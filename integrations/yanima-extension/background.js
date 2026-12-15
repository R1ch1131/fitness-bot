const DEFAULT_SERVER = 'https://fitness-bot-9f8m.onrender.com';

async function getConfig() {
  const data = await chrome.storage.local.get({
    serverUrl: DEFAULT_SERVER,
    autoSync: true,
    syncedKeys: {},
    lastSynced: null,
  });
  return {
    serverUrl: (data.serverUrl || DEFAULT_SERVER).replace(/\/+$/, ''),
    autoSync: data.autoSync !== false,
    syncedKeys: data.syncedKeys || {},
    lastSynced: data.lastSynced || null,
  };
}

async function sendEpisodeToFitPulse(payload) {
  const cfg = await getConfig();
  const res = await fetch(`${cfg.serverUrl}/api/media/anime/episode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: payload.title,
      episode: Number(payload.episode),
      total: payload.total ? Number(payload.total) : null,
      cover_image: payload.coverImage || null,
    }),
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error('Сервер Render ещё просыпается. Повтори через пару секунд.');
  }

  if (!res.ok) {
    throw new Error(json?.detail || `Ошибка сервера (${res.status})`);
  }

  const key = `${payload.title.trim().toLowerCase()}::${payload.episode}`;
  const nextSynced = { ...cfg.syncedKeys, [key]: Date.now() };
  // Keep last 200 synced episode markers
  const entries = Object.entries(nextSynced).sort((a, b) => b[1] - a[1]).slice(0, 200);
  const lastSynced = {
    title: payload.title,
    episode: Number(payload.episode),
    total: payload.total || null,
    action: json?.action || 'updated',
    at: new Date().toISOString(),
  };

  await chrome.storage.local.set({
    syncedKeys: Object.fromEntries(entries),
    lastSynced,
  });

  return { ok: true, action: json?.action || 'updated', item: json?.item, lastSynced };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'FITPULSE_SYNC_EPISODE') {
    sendEpisodeToFitPulse(message.payload)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Ошибка сети' }));
    return true;
  }

  if (message.type === 'FITPULSE_GET_STATE') {
    getConfig()
      .then((cfg) => sendResponse({ ok: true, ...cfg }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});
