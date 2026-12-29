"""Smart Windows background auto-tracker for Python/coding study time -> FitPulse.

Zero external dependencies (Python 3 stdlib + Win32 ctypes only).
What makes it smart (zero fake 8-hour sessions):
- Detects active Python IDEs (VS Code, PyCharm, IDLE, Cursor, etc.), terminals running Python,
  and browser study tabs (e.g. "Основы Python", Stepik, LeetCode, Metanit, Python docs, YouTube Python).
- Two-phase Retroactive AFK Rollback:
    * Passive reading/thinking time is buffered as unconfirmed until you actually interact
      (type, click, scroll) within the AFK window (2 min for code/text, 10 min for video).
    * If you finish one task and walk away (or fall asleep), the unconfirmed tail is
      DISCARDED completely — zero phantom minutes, zero 8-hour ghost sessions!
- Tracks Focus Quality (active input ticks, distractions when hopping to games/chat/memes,
  longest uninterrupted Deep Work block) and extracts exact lesson/file topics automatically.
- Buffers offline time locally in pending_sync.json so zero real minutes are lost.
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes
import json
import re
import socket
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

BASE_DIR = Path(__file__).resolve().parent
CONFIG_FILE = BASE_DIR / "study-tracker-config.json"
PENDING_FILE = BASE_DIR / "pending_sync.json"
LOG_FILE = BASE_DIR / "tracker.log"
STATUS_FILE = BASE_DIR / "status.json"

TZ_OMSK = timezone(timedelta(hours=6))
POLL_INTERVAL_SECONDS = 5
FLUSH_INTERVAL_SECONDS = 30
DISTRACTION_MAX_AWAY_SECONDS = 300  # Away < 5 min and back to study => distraction
DISTRACTION_MIN_AWAY_SECONDS = 5    # Ignore instant Alt-Tab flashes (< 5s)
SLEEP_GAP_THRESHOLD_SECONDS = 25    # If loop slept >25s (PC sleep/hibernate), drop tick & reset block

DEFAULT_CONFIG: Dict[str, Any] = {
    "server_url": "https://fitness-bot-9f8m.onrender.com",
    "api_token": "",
    "device_name": "",
    "afk_seconds_coding": 120,
    "afk_seconds_video": 600,
    "ide_processes": [
        "code.exe",
        "pycharm64.exe",
        "pycharm.exe",
        "cursor.exe",
        "windsurf.exe",
        "thonny.exe",
        "idle.exe",
        "jupyter-lab.exe",
        "dataspell64.exe",
    ],
    "browser_processes": [
        "chrome.exe",
        "msedge.exe",
        "browser.exe",
        "yandex.exe",
        "firefox.exe",
        "opera.exe",
        "brave.exe",
        "vivaldi.exe",
    ],
    "terminal_processes": [
        "windowsterminal.exe",
        "powershell.exe",
        "pwsh.exe",
        "cmd.exe",
    ],
    "browser_keywords": [
        "python",
        "питон",
        "основы python",
        "stepik",
        "leetcode",
        "codewars",
        "хендбук",
        "handbook",
        "яндекс учебник",
        "практикум",
        "metanit",
        "pythontutor",
        "jupyter",
        "colab",
        "docs.python",
        "real python",
        "w3schools",
        "fastapi",
        "django",
        "pytest",
        "codeforces",
        "acmp",
        "algocode",
        "алгоритм",
        "структуры данных",
    ],
    "terminal_keywords": [
        "python",
        ".py",
        "pytest",
        "pip",
        "jupyter",
        "venv",
    ],
    "video_keywords": [
        "youtube",
        "rutube",
        "vk видео",
        "vimeo",
        "видеоурок",
        "лекция",
    ],
    "exclude_keywords": [
        "yanima",
        "twitch",
        "кинопоиск",
        "netflix",
        "tiktok",
        "instagram",
        "steam",
    ],
}

PROCESS_LABELS = {
    "code.exe": "VS Code",
    "pycharm64.exe": "PyCharm",
    "pycharm.exe": "PyCharm",
    "cursor.exe": "Cursor",
    "windsurf.exe": "Windsurf",
    "thonny.exe": "Thonny",
    "idle.exe": "Python IDLE",
    "pythonw.exe": "Python IDLE",
    "jupyter-lab.exe": "JupyterLab",
    "dataspell64.exe": "DataSpell",
    "chrome.exe": "Chrome",
    "msedge.exe": "Edge",
    "browser.exe": "Яндекс Браузер",
    "yandex.exe": "Яндекс Браузер",
    "firefox.exe": "Firefox",
    "opera.exe": "Opera",
    "brave.exe": "Brave",
    "vivaldi.exe": "Vivaldi",
    "windowsterminal.exe": "Terminal",
    "powershell.exe": "PowerShell",
    "pwsh.exe": "PowerShell",
    "cmd.exe": "CMD",
}

GENERIC_SITE_SEGMENTS = {
    "google chrome",
    "microsoft edge",
    "яндекс браузер",
    "mozilla firefox",
    "youtube",
    "rutube",
    "основы python",
    "python",
    "stepik",
    "leetcode",
    "codewars",
    "metanit",
    "яндекс хендбук",
    "хендбук",
    "visual studio code",
    "cursor",
    "windsurf",
    "pycharm",
    "welcome",
    "get started",
}


# ---- Win32 helpers ----
user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32


class LASTINPUTINFO(ctypes.Structure):
    _fields_ = [("cbSize", ctypes.wintypes.UINT), ("dwTime", ctypes.wintypes.DWORD)]


def get_input_state() -> Tuple[float, int]:
    """Returns (idle_seconds, last_input_dw_time)."""
    lii = LASTINPUTINFO()
    lii.cbSize = ctypes.sizeof(LASTINPUTINFO)
    if not user32.GetLastInputInfo(ctypes.byref(lii)):
        return 0.0, 0
    now_tick = kernel32.GetTickCount() & 0xFFFFFFFF
    last_tick = lii.dwTime & 0xFFFFFFFF
    elapsed_ms = (now_tick - last_tick) & 0xFFFFFFFF
    return elapsed_ms / 1000.0, int(last_tick)


def get_idle_seconds() -> float:
    return get_input_state()[0]


def get_foreground_window_info() -> Tuple[str, str]:
    """Returns (process_exe_lower, window_title)."""
    hwnd = user32.GetForegroundWindow()
    if not hwnd:
        return "", ""

    length = user32.GetWindowTextLengthW(hwnd)
    title = ""
    if length > 0:
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()

    pid = ctypes.wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    proc_name = ""
    if pid.value:
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        hproc = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
        if hproc:
            try:
                size = ctypes.wintypes.DWORD(1024)
                pbuf = ctypes.create_unicode_buffer(1024)
                if kernel32.QueryFullProcessImageNameW(hproc, 0, pbuf, ctypes.byref(size)):
                    proc_name = Path(pbuf.value).name.lower()
            finally:
                kernel32.CloseHandle(hproc)
    return proc_name, title


def acquire_single_instance_mutex():
    """Prevents multiple copies of the tracker from running simultaneously."""
    ERROR_ALREADY_EXISTS = 183
    handle = kernel32.CreateMutexW(None, False, "Local\\FitPulsePythonStudyTrackerV1")
    if not handle:
        return None
    if kernel32.GetLastError() == ERROR_ALREADY_EXISTS:
        kernel32.CloseHandle(handle)
        return None
    return handle


def log(msg: str) -> None:
    line = f"[{datetime.now(TZ_OMSK).strftime('%Y-%m-%d %H:%M:%S')}] {msg}"
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
        if LOG_FILE.stat().st_size > 65536:
            lines = LOG_FILE.read_text(encoding="utf-8").splitlines()[-200:]
            LOG_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")
    except Exception:
        pass


def load_config() -> Dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    if CONFIG_FILE.exists():
        try:
            raw = json.loads(CONFIG_FILE.read_text(encoding="utf-8-sig"))
            if isinstance(raw, dict):
                cfg.update(raw)
        except Exception as err:
            log(f"Config parse warning: {err}")
    cfg["server_url"] = str(cfg.get("server_url") or DEFAULT_CONFIG["server_url"]).rstrip("/")
    cfg["api_token"] = str(cfg.get("api_token") or "").strip()
    dev = str(cfg.get("device_name") or "").strip()
    if not dev:
        try:
            dev = socket.gethostname()[:40]
        except Exception:
            dev = "PC"
    cfg["device_name"] = dev
    return cfg


def extract_topic(proc: str, title: str) -> str:
    """Extracts a clean human-readable lesson / file topic from a window title."""
    clean = re.sub(r"^\(\d+\)\s*", "", str(title or "").strip())
    clean = clean.lstrip("●•* ").strip()
    if not clean:
        return PROCESS_LABELS.get(proc, "Python")

    # Strip known browser / IDE trailing suffixes
    for suffix in (
        " - Google Chrome",
        " — Google Chrome",
        " - Microsoft Edge",
        " — Microsoft Edge",
        " — Яндекс Браузер",
        " - Яндекс Браузер",
        " - Mozilla Firefox",
        " - Visual Studio Code",
        " — Visual Studio Code",
        " - Cursor",
        " - Windsurf",
        " - YouTube",
    ):
        if clean.lower().endswith(suffix.lower()):
            clean = clean[: -len(suffix)].strip()

    # Check if there is an explicit .py filename in IDE titles
    py_match = re.search(r"([A-Za-zА-Яа-я0-9_\-]+\.py)\b", clean)
    if py_match and proc in (
        "code.exe",
        "pycharm64.exe",
        "pycharm.exe",
        "cursor.exe",
        "windsurf.exe",
        "thonny.exe",
        "idle.exe",
        "pythonw.exe",
        "python.exe",
    ):
        return py_match.group(1)[:48]

    # Split multi-segment titles ("Условный оператор — Основы Python")
    parts = [p.strip() for p in re.split(r"\s+[—–\-|]\s+", clean) if p.strip()]
    if parts:
        # Prefer first non-generic segment (usually the exact lesson/article/task)
        for seg in parts:
            if seg.lower() not in GENERIC_SITE_SEGMENTS and len(seg) >= 2:
                return seg[:48]
        return parts[0][:48]

    return clean[:48] or "Python"


def classify_window(proc: str, title: str, cfg: Dict[str, Any]) -> Tuple[bool, str, bool]:
    """Returns (is_study, friendly_label, is_video_tab)."""
    if not proc:
        return False, "", False

    # Never count Windows Lock Screen / Credential UI
    if proc in ("lockapp.exe", "logonui.exe", "screensaver.scr", "searchhost.exe", "shellexperiencehost.exe"):
        return False, "", False

    title_lower = title.lower()
    excludes = [str(k).lower() for k in cfg.get("exclude_keywords", []) if k]
    if any(ex in title_lower for ex in excludes):
        return False, "", False

    ide_procs = {str(p).lower() for p in cfg.get("ide_processes", [])}
    browser_procs = {str(p).lower() for p in cfg.get("browser_processes", [])}
    term_procs = {str(p).lower() for p in cfg.get("terminal_processes", [])}

    base_label = PROCESS_LABELS.get(proc, proc.replace(".exe", ""))

    # 1. Direct Python / Coding IDE
    if proc in ide_procs:
        return True, base_label, False

    # Python IDLE runs as pythonw.exe
    if proc in ("pythonw.exe", "python.exe") and ("idle" in title_lower or ".py" in title_lower):
        return True, "Python IDLE", False

    # 2. Browser studying Python / algorithms / courses
    if proc in browser_procs:
        keywords = [str(k).lower() for k in cfg.get("browser_keywords", []) if k]
        if any(kw in title_lower for kw in keywords):
            video_kws = [str(k).lower() for k in cfg.get("video_keywords", []) if k]
            is_video = any(vk in title_lower for vk in video_kws)
            short_title = title
            for suffix in (
                " - Google Chrome",
                " — Google Chrome",
                " - Microsoft Edge",
                " — Яндекс Браузер",
                " - Mozilla Firefox",
            ):
                if short_title.endswith(suffix):
                    short_title = short_title[: -len(suffix)].strip()
            if "—" in short_title:
                tail = short_title.split("—")[-1].strip()
                if 3 <= len(tail) <= 34:
                    short_title = tail
            short_title = short_title[:36].strip()
            label = f"{base_label} · {short_title}" if short_title else f"{base_label} · Python"
            return True, label, is_video
        return False, "", False

    # 3. Terminal running Python
    if proc in term_procs:
        tkws = [str(k).lower() for k in cfg.get("terminal_keywords", []) if k]
        if any(kw in title_lower for kw in tkws):
            return True, f"{base_label} · Python", False

    return False, "", False


class StudyActivityEngine:
    """Two-phase activity engine with retroactive AFK rollback, distraction counter, and deep blocks."""

    def __init__(self) -> None:
        self.prev_input_tick: Optional[int] = None
        self.unconfirmed_sec: int = 0
        self.unconfirmed_meta: Optional[Dict[str, Any]] = None
        self.deep_block_sec: int = 0
        self.was_studying_for_distraction: bool = False
        self.away_started_mono: Optional[float] = None
        self.state: str = "idle"  # "active" | "reading" | "afk" | "away" | "idle"

    def _clear_unconfirmed(self) -> None:
        self.unconfirmed_sec = 0
        self.unconfirmed_meta = None

    def step(
        self,
        *,
        now_mono: float,
        dt: int,
        today_iso: str,
        proc: str,
        title: str,
        idle_sec: float,
        last_input_tick: int,
        cfg: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Processes one poll tick and returns confirmed deltas (if any) + live state."""
        # Sleep/hibernate safeguard: if machine slept between ticks, drop everything stale
        if dt > SLEEP_GAP_THRESHOLD_SECONDS:
            self._clear_unconfirmed()
            self.deep_block_sec = 0
            self.was_studying_for_distraction = False
            self.away_started_mono = None
            self.prev_input_tick = last_input_tick
            self.state = "afk"
            return {
                "confirmed_seconds": 0,
                "active_input_seconds": 0,
                "distractions": 0,
                "deep_block_seconds": 0,
                "is_studying": False,
                "is_afk": True,
                "is_video": False,
                "label": "",
                "topic": "",
                "title": title,
                "date_iso": today_iso,
                "state": self.state,
            }

        is_study, label, is_video = classify_window(proc, title, cfg)
        topic = extract_topic(proc, title) if is_study else ""
        afk_limit = int(cfg.get("afk_seconds_video", 600) if is_video else cfg.get("afk_seconds_coding", 120))

        if self.prev_input_tick is not None:
            had_real_input = last_input_tick != self.prev_input_tick
        else:
            had_real_input = idle_sec <= POLL_INTERVAL_SECONDS + 1.0
        self.prev_input_tick = last_input_tick

        confirmed_seconds = 0
        active_input_seconds = 0
        distractions = 0
        out_label = label
        out_topic = topic
        out_title = title
        out_date = today_iso
        out_video = is_video

        if is_study:
            if idle_sec < afk_limit:
                # Did user just return from a short non-study distraction?
                if self.away_started_mono is not None:
                    away_dur = now_mono - self.away_started_mono
                    self.away_started_mono = None
                    if self.was_studying_for_distraction:
                        if DISTRACTION_MIN_AWAY_SECONDS <= away_dur <= DISTRACTION_MAX_AWAY_SECONDS:
                            distractions = 1
                        elif away_dur > DISTRACTION_MAX_AWAY_SECONDS:
                            self.deep_block_sec = 0

                if had_real_input:
                    # Confirm any pending reading/thinking seconds from the study window + this tick!
                    extra = 0
                    extra_meta = None
                    if self.unconfirmed_sec > 0:
                        extra = self.unconfirmed_sec
                        extra_meta = self.unconfirmed_meta
                        self._clear_unconfirmed()
                    if extra > 0 and isinstance(extra_meta, dict) and extra_meta.get("label") and extra_meta.get("label") != label:
                        # Credit the confirmed passive reading/video tail to the previous study app/topic cleanly
                        confirmed_seconds = extra
                        out_label = str(extra_meta.get("label") or label)
                        out_topic = str(extra_meta.get("topic") or topic)
                        out_title = str(extra_meta.get("title") or title)
                        out_date = str(extra_meta.get("date_iso") or today_iso)
                        out_video = bool(extra_meta.get("is_video"))
                        # Keep current tick as active_input for the new window on next commit or include dt now
                        confirmed_seconds += dt
                        active_input_seconds = dt
                    else:
                        confirmed_seconds = extra + dt
                        active_input_seconds = dt
                    self.deep_block_sec += confirmed_seconds
                    self.was_studying_for_distraction = True
                    self.state = "active"
                else:
                    # Reading / thinking / watching video without touching keyboard/mouse yet.
                    # Buffer it as UNCONFIRMED so if user walked away, it will be DROPPED at AFK cutoff!
                    if self.unconfirmed_meta is not None and self.unconfirmed_meta.get("label") != label:
                        # Switched between study windows (e.g. Chrome -> VS Code) -> implies user clicked/Alt-Tabbed!
                        # Treat window switch between study apps as active engagement.
                        extra = self.unconfirmed_sec
                        self._clear_unconfirmed()
                        confirmed_seconds = extra + dt
                        active_input_seconds = dt
                        self.deep_block_sec += confirmed_seconds
                        self.was_studying_for_distraction = True
                        self.state = "active"
                    else:
                        self.unconfirmed_sec = min(afk_limit, self.unconfirmed_sec + dt)
                        self.unconfirmed_meta = {
                            "date_iso": today_iso,
                            "label": label,
                            "topic": topic,
                            "title": title,
                            "is_video": is_video,
                        }
                        self.state = "reading"
            else:
                # AFK cutoff reached! DISCARD unconfirmed tail completely -> ZERO phantom minutes!
                self._clear_unconfirmed()
                self.deep_block_sec = 0
                self.was_studying_for_distraction = False
                self.away_started_mono = None
                self.state = "afk"
        else:
            # Switched to non-study window (Telegram, game, YouTube memes, desktop, lock screen).
            # Drop unconfirmed tail so passive staring before leaving doesn't leak into stats.
            self._clear_unconfirmed()
            if self.was_studying_for_distraction and self.away_started_mono is None:
                self.away_started_mono = now_mono
            if self.away_started_mono is not None and (now_mono - self.away_started_mono) > DISTRACTION_MAX_AWAY_SECONDS:
                self.deep_block_sec = 0
                self.was_studying_for_distraction = False
            self.state = "away"

        return {
            "confirmed_seconds": confirmed_seconds,
            "active_input_seconds": active_input_seconds,
            "distractions": distractions,
            "deep_block_seconds": self.deep_block_sec,
            "is_studying": self.state in ("active", "reading"),
            "is_afk": self.state == "afk",
            "is_video": out_video,
            "label": out_label,
            "topic": out_topic,
            "title": out_title,
            "date_iso": out_date,
            "state": self.state,
        }


def load_pending() -> Dict[str, Any]:
    if PENDING_FILE.exists():
        try:
            data = json.loads(PENDING_FILE.read_text(encoding="utf-8-sig"))
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return {}


def save_pending(pending: Dict[str, Any]) -> None:
    try:
        tmp = PENDING_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(pending, ensure_ascii=False), encoding="utf-8")
        tmp.replace(PENDING_FILE)
    except Exception:
        pass


def send_heartbeat(
    cfg: Dict[str, Any],
    *,
    delta_seconds: int,
    active_input_seconds: int,
    distractions: int,
    deep_block_seconds: int,
    app_label: str,
    topic: str,
    title: str,
    tracking: bool,
    idle: bool,
    mode: str,
    date_iso: str,
    heartbeat_id: str,
) -> Tuple[bool, Optional[Dict[str, Any]]]:
    token = cfg.get("api_token", "")
    if not token:
        return False, {"error": "no_api_token"}

    url = f"{cfg['server_url']}/api/study/pc-heartbeat"
    payload = json.dumps(
        {
            "delta_seconds": int(max(0, delta_seconds)),
            "active_input_seconds": int(max(0, active_input_seconds)),
            "distractions": int(max(0, distractions)),
            "deep_block_seconds": int(max(0, deep_block_seconds)),
            "app": app_label[:80],
            "device": str(cfg.get("device_name") or "PC")[:60],
            "topic": topic[:80] if topic else None,
            "title": title[:200],
            "tracking": bool(tracking),
            "idle": bool(idle),
            "mode": mode,
            "date": date_iso,
            "heartbeat_id": heartbeat_id,
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        url,
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "FitPulse-PC-StudyTracker/2.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return True, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as err:
        log(f"Sync HTTP {err.code}: {err.reason}")
        return False, {"error": f"HTTP {err.code}"}
    except Exception as err:
        log(f"Sync network error: {type(err).__name__}: {err}")
        return False, {"error": str(err)}


def write_status(info: Dict[str, Any]) -> None:
    try:
        STATUS_FILE.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def main() -> None:
    mutex = acquire_single_instance_mutex()
    if not mutex:
        return

    log("FitPulse Smart PC Study Tracker v2 started.")
    engine = StudyActivityEngine()
    pending = load_pending()
    last_flush_ts = time.monotonic()
    last_poll_ts = time.monotonic()
    prev_state = "idle"
    last_label = ""
    last_topic = ""
    last_title = ""
    config_mtime = 0.0
    cfg = load_config()
    if CONFIG_FILE.exists():
        config_mtime = CONFIG_FILE.stat().st_mtime

    try:
        while True:
            time.sleep(POLL_INTERVAL_SECONDS)
            now_mono = time.monotonic()
            raw_dt = max(1, int(round(now_mono - last_poll_ts)))
            last_poll_ts = now_mono

            # Hot-reload config if user updated token/keywords
            if CONFIG_FILE.exists():
                mt = CONFIG_FILE.stat().st_mtime
                if mt != config_mtime:
                    config_mtime = mt
                    cfg = load_config()
                    log("Reloaded study-tracker-config.json")

            proc, title = get_foreground_window_info()
            idle_sec, last_input_tick = get_input_state()
            today_iso = datetime.now(TZ_OMSK).date().isoformat()

            res = engine.step(
                now_mono=now_mono,
                dt=raw_dt,
                today_iso=today_iso,
                proc=proc,
                title=title,
                idle_sec=idle_sec,
                last_input_tick=last_input_tick,
                cfg=cfg,
            )

            if res["confirmed_seconds"] > 0 or res["distractions"] > 0:
                app_label = res["label"] or "PC"
                topic = res["topic"] or ""
                mode = "video" if res["is_video"] else "coding"
                key = f"{res['date_iso']}||{app_label}||{topic}"
                bucket = pending.get(key)
                if not isinstance(bucket, dict):
                    bucket = {
                        "seconds": 0,
                        "active_input_seconds": 0,
                        "distractions": 0,
                        "deep_block_seconds": 0,
                        "title": res["title"],
                        "topic": topic,
                        "mode": mode,
                        "hb_id": str(uuid.uuid4())[:16],
                    }
                    pending[key] = bucket
                bucket["seconds"] = int(bucket.get("seconds") or 0) + res["confirmed_seconds"]
                bucket["active_input_seconds"] = (
                    int(bucket.get("active_input_seconds") or 0) + res["active_input_seconds"]
                )
                bucket["distractions"] = int(bucket.get("distractions") or 0) + res["distractions"]
                bucket["deep_block_seconds"] = max(
                    int(bucket.get("deep_block_seconds") or 0),
                    int(res["deep_block_seconds"]),
                )
                bucket["title"] = res["title"]
                bucket["mode"] = mode

            if res["label"]:
                last_label = res["label"]
                last_topic = res["topic"]
                last_title = res["title"]

            cur_state = res["state"]
            state_changed_to_pause = (prev_state in ("active", "reading")) and (cur_state in ("afk", "away"))
            should_flush = False
            if pending and (now_mono - last_flush_ts >= FLUSH_INTERVAL_SECONDS):
                should_flush = True
            elif state_changed_to_pause:
                should_flush = True

            if should_flush:
                last_flush_ts = now_mono
                sent_any = False
                for key in list(pending.keys()):
                    bucket = pending.get(key)
                    if not isinstance(bucket, dict):
                        pending.pop(key, None)
                        continue
                    sec = int(bucket.get("seconds") or 0)
                    dist = int(bucket.get("distractions") or 0)
                    if sec <= 0 and dist <= 0:
                        pending.pop(key, None)
                        continue
                    parts = key.split("||")
                    date_part = parts[0]
                    app_part = parts[1] if len(parts) > 1 else "PC"
                    topic_part = parts[2] if len(parts) > 2 else str(bucket.get("topic") or "")
                    chunk = min(600, sec)
                    active_chunk = min(chunk, int(bucket.get("active_input_seconds") or 0))
                    ok, _ = send_heartbeat(
                        cfg,
                        delta_seconds=chunk,
                        active_input_seconds=active_chunk,
                        distractions=dist,
                        deep_block_seconds=int(bucket.get("deep_block_seconds") or 0),
                        app_label=app_part,
                        topic=topic_part,
                        title=str(bucket.get("title") or ""),
                        tracking=res["is_studying"],
                        idle=res["is_afk"],
                        mode=str(bucket.get("mode") or "coding"),
                        date_iso=date_part,
                        heartbeat_id=str(bucket.get("hb_id") or str(uuid.uuid4())[:16]),
                    )
                    if ok:
                        sent_any = True
                        rem = sec - chunk
                        if rem > 0:
                            bucket["seconds"] = rem
                            bucket["active_input_seconds"] = max(
                                0, int(bucket.get("active_input_seconds") or 0) - active_chunk
                            )
                            bucket["distractions"] = 0
                            bucket["hb_id"] = str(uuid.uuid4())[:16]
                        else:
                            pending.pop(key, None)
                    else:
                        break

                if not sent_any and state_changed_to_pause and cfg.get("api_token"):
                    send_heartbeat(
                        cfg,
                        delta_seconds=0,
                        active_input_seconds=0,
                        distractions=0,
                        deep_block_seconds=0,
                        app_label=last_label or "PC",
                        topic=last_topic,
                        title=last_title,
                        tracking=False,
                        idle=res["is_afk"],
                        mode="video" if res["is_video"] else "coding",
                        date_iso=today_iso,
                        heartbeat_id=str(uuid.uuid4())[:16],
                    )
                save_pending(pending)

            write_status(
                {
                    "updated_at": datetime.now(TZ_OMSK).isoformat(),
                    "state": cur_state,
                    "tracking_now": res["is_studying"],
                    "is_afk": res["is_afk"],
                    "process": proc,
                    "label": res["label"],
                    "topic": res["topic"],
                    "title": title[:120],
                    "idle_seconds": round(idle_sec, 1),
                    "unconfirmed_seconds": engine.unconfirmed_sec,
                    "deep_block_seconds": engine.deep_block_sec,
                    "pending_buckets": len(pending),
                    "token_configured": bool(cfg.get("api_token")),
                }
            )
            prev_state = cur_state
    finally:
        kernel32.CloseHandle(mutex)


if __name__ == "__main__":
    main()
