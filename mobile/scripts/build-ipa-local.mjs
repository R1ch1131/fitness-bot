import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOBILE_DIR = path.resolve(__dirname, '..');
const DEFAULT_BASE_IPA = path.join(MOBILE_DIR, '.base-ipa', 'FitPulse-base.ipa');
const DEFAULT_OUT_IPA = path.join(os.homedir(), 'Downloads', 'FitPulse-latest.ipa');
const BUNDLE_ENTRY_NAME = 'Payload/FitPulse.app/main.jsbundle';

// Standard IEEE 802.3 CRC-32 table
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
  const time =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, date.getFullYear()) - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { time, dosDate };
}

/**
 * Replaces a single file inside an existing .ipa (ZIP) while copying every other
 * entry's raw compressed bytes, local headers, central directory metadata, and
 * Unix permissions (e.g. 0755 on Mach-O binaries) BIT-FOR-BIT verbatim.
 */
function patchIpaZip(baseIpaPath, outIpaPath, targetEntryName, newFileBytes) {
  const src = fs.readFileSync(baseIpaPath);

  // Locate End of Central Directory (EOCD)
  let eocdOffset = -1;
  const minPos = Math.max(0, src.length - 65557);
  for (let i = src.length - 22; i >= minPos; i--) {
    if (src.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid base IPA: EOCD record not found.');
  }

  const totalEntries = src.readUInt16LE(eocdOffset + 10);
  const cdOffset = src.readUInt32LE(eocdOffset + 16);

  // Parse all Central Directory records
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (src.readUInt32LE(p) !== 0x02014b50) {
      throw new Error(`Invalid Central Directory signature at offset ${p}`);
    }
    const nameLen = src.readUInt16LE(p + 28);
    const extraLen = src.readUInt16LE(p + 30);
    const commentLen = src.readUInt16LE(p + 32);
    const flags = src.readUInt16LE(p + 8);
    if (flags & 0x08) {
      throw new Error('Base IPA uses streaming data descriptors (bit 3), unsupported by fast patcher.');
    }
    const compSize = src.readUInt32LE(p + 20);
    const localHeaderOffset = src.readUInt32LE(p + 42);
    const name = src.toString('utf8', p + 46, p + 46 + nameLen);
    const cdRecordLen = 46 + nameLen + extraLen + commentLen;
    const cdSlice = src.subarray(p, p + cdRecordLen);

    entries.push({
      name,
      compSize,
      localHeaderOffset,
      cdSlice,
    });
    p += cdRecordLen;
  }

  let replaced = false;
  const outLocalChunks = [];
  const outCdChunks = [];
  let currentOffset = 0;

  for (const entry of entries) {
    const lhOff = entry.localHeaderOffset;
    if (src.readUInt32LE(lhOff) !== 0x04034b50) {
      throw new Error(`Invalid Local File Header for ${entry.name} at offset ${lhOff}`);
    }
    const lhNameLen = src.readUInt16LE(lhOff + 26);
    const lhExtraLen = src.readUInt16LE(lhOff + 28);
    const lhDataStart = lhOff + 30 + lhNameLen + lhExtraLen;
    const lhEnd = lhDataStart + entry.compSize;

    if (entry.name !== targetEntryName) {
      // Copy local header + compressed payload verbatim
      const rawLocal = src.subarray(lhOff, lhEnd);
      outLocalChunks.push(rawLocal);

      // Copy central directory record verbatim, updating only localHeaderOffset
      const newCd = Buffer.from(entry.cdSlice);
      newCd.writeUInt32LE(currentOffset, 42);
      outCdChunks.push(newCd);
      currentOffset += rawLocal.length;
    } else {
      replaced = true;
      const compressed = zlib.deflateRawSync(newFileBytes, { level: 9 });
      const fileCrc = crc32(newFileBytes);
      const { time, dosDate } = toDosTimeDate(new Date());
      const nameBuf = Buffer.from(entry.name, 'utf8');

      // Local File Header (30 bytes + name)
      const lh = Buffer.alloc(30 + nameBuf.length);
      lh.writeUInt32LE(0x04034b50, 0); // signature
      lh.writeUInt16LE(20, 4); // version needed to extract (2.0)
      lh.writeUInt16LE(0, 6); // general purpose bit flag
      lh.writeUInt16LE(8, 8); // compression method: deflate
      lh.writeUInt16LE(time, 10);
      lh.writeUInt16LE(dosDate, 12);
      lh.writeUInt32LE(fileCrc, 14);
      lh.writeUInt32LE(compressed.length, 18);
      lh.writeUInt32LE(newFileBytes.length, 22);
      lh.writeUInt16LE(nameBuf.length, 26);
      lh.writeUInt16LE(0, 28); // extra len
      nameBuf.copy(lh, 30);

      outLocalChunks.push(lh, compressed);

      // Central Directory Header (preserve original Unix versionMadeBy & externalFileAttributes)
      const origVersionMadeBy = entry.cdSlice.readUInt16LE(4);
      const origExtAttrs = entry.cdSlice.readUInt32LE(38);
      const cd = Buffer.alloc(46 + nameBuf.length);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(origVersionMadeBy, 4);
      cd.writeUInt16LE(20, 6); // version needed
      cd.writeUInt16LE(0, 8); // flags
      cd.writeUInt16LE(8, 10); // deflate
      cd.writeUInt16LE(time, 12);
      cd.writeUInt16LE(dosDate, 14);
      cd.writeUInt32LE(fileCrc, 16);
      cd.writeUInt32LE(compressed.length, 20);
      cd.writeUInt32LE(newFileBytes.length, 24);
      cd.writeUInt16LE(nameBuf.length, 28);
      cd.writeUInt16LE(0, 30); // extra
      cd.writeUInt16LE(0, 32); // comment
      cd.writeUInt16LE(0, 34); // disk start
      cd.writeUInt16LE(0, 36); // internal attrs
      cd.writeUInt32LE(origExtAttrs, 38); // preserve exact Unix mode 0100644
      cd.writeUInt32LE(currentOffset, 42);
      nameBuf.copy(cd, 46);

      outCdChunks.push(cd);
      currentOffset += lh.length + compressed.length;
    }
  }

  if (!replaced) {
    throw new Error(`Target entry ${targetEntryName} not found inside base IPA.`);
  }

  const newCdOffset = currentOffset;
  const newCdSize = outCdChunks.reduce((sum, b) => sum + b.length, 0);

  // End of Central Directory (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(newCdSize, 12);
  eocd.writeUInt32LE(newCdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  const finalBuf = Buffer.concat([...outLocalChunks, ...outCdChunks, eocd]);
  fs.mkdirSync(path.dirname(outIpaPath), { recursive: true });
  fs.writeFileSync(outIpaPath, finalBuf);
  return { totalEntries: entries.length, outSize: finalBuf.length };
}

function findHermesc() {
  const platformBin =
    process.platform === 'win32'
      ? path.join('win64-bin', 'hermesc.exe')
      : process.platform === 'darwin'
      ? path.join('osx-bin', 'hermesc')
      : path.join('linux64-bin', 'hermesc');

  const candidates = [
    path.join(MOBILE_DIR, 'node_modules', 'hermes-compiler', 'hermesc', platformBin),
    path.join(MOBILE_DIR, 'node_modules', 'react-native', 'sdks', 'hermesc', platformBin),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('hermesc compiler binary not found in node_modules.');
}

function main() {
  const args = process.argv.slice(2);
  const baseIpa = args[0] ? path.resolve(args[0]) : DEFAULT_BASE_IPA;
  const outIpa = args[1] ? path.resolve(args[1]) : DEFAULT_OUT_IPA;

  if (!fs.existsSync(baseIpa)) {
    throw new Error(
      `Base IPA not found at ${baseIpa}. Pass an existing FitPulse.ipa path as first argument.`
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitpulse-ipa-'));
  const rawBundle = path.join(tmpDir, 'main.js');
  const hbcBundle = path.join(tmpDir, 'main.jsbundle');
  const assetsDir = path.join(tmpDir, 'assets');

  try {
    console.log('1/3 Bundling iOS production JS with Metro...');
    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    execFileSync(
      npxCmd,
      [
        'expo',
        'export:embed',
        '--platform',
        'ios',
        '--dev',
        'false',
        '--entry-file',
        'index.ts',
        '--bundle-output',
        rawBundle,
        '--assets-dest',
        assetsDir,
      ],
      { cwd: MOBILE_DIR, stdio: 'inherit', shell: process.platform === 'win32' }
    );

    console.log('2/3 Compiling to Hermes bytecode (HBC v99)...');
    const hermesc = findHermesc();
    execFileSync(hermesc, ['-emit-binary', '-O', '-out', hbcBundle, rawBundle], {
      cwd: MOBILE_DIR,
      stdio: 'pipe',
    });

    const hbcBytes = fs.readFileSync(hbcBundle);
    const magic = hbcBytes.subarray(0, 8).toString('hex');
    const hbcVersion = hbcBytes.readUInt32LE(8);
    if (magic !== 'c61fbc03c103191f') {
      throw new Error(`Unexpected Hermes header magic: ${magic}`);
    }
    console.log(`    Hermes bundle ready: ${hbcBytes.length} bytes (HBC v${hbcVersion})`);

    console.log('3/3 Repacking FitPulse.ipa preserving all native Mach-O binaries & Unix modes...');
    const res = patchIpaZip(baseIpa, outIpa, BUNDLE_ENTRY_NAME, hbcBytes);
    console.log(
      `\n✅ Done! Built ${outIpa} (${(res.outSize / 1024 / 1024).toFixed(2)} MB, ${res.totalEntries} entries)`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
