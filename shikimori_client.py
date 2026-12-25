"""Public Shikimori.io API client for syncing watched anime lists into FitPulse."""
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from threading import Lock
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

SHIKIMORI_BASE = "https://shikimori.io"
DEFAULT_SHIKIMORI_USERNAME = "R1ch1131"
USER_AGENT = "FitPulse/1.0 (https://github.com/R1ch1131/fitness-bot)"

_anime_cache: Dict[int, Tuple[float, Dict[str, Any]]] = {}
_anime_cache_lock = Lock()
_related_cache: Dict[int, Tuple[float, List[Dict[str, Any]]]] = {}
_related_cache_lock = Lock()
_shiki_req_lock = Lock()
_shiki_last_req = 0.0

STATUS_MAP = {
    "watching": "active",
    "rewatching": "active",
    "on_hold": "active",
    "completed": "finished",
    "planned": "planned",
}


def get_configured_username(override: str = "") -> str:
    return (override or os.getenv("SHIKIMORI_USERNAME") or DEFAULT_SHIKIMORI_USERNAME).strip()


def _shiki_get(path: str) -> Any:
    global _shiki_last_req
    url = f"{SHIKIMORI_BASE}{path}"
    for attempt in range(2):
        with _shiki_req_lock:
            wait = 0.35 - (time.monotonic() - _shiki_last_req)
            if wait > 0:
                time.sleep(wait)
            _shiki_last_req = time.monotonic()
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as err:
            if err.code == 429 and attempt == 0:
                retry_after = err.headers.get("Retry-After") if err.headers else None
                delay = float(retry_after) if retry_after and retry_after.replace(".", "", 1).isdigit() else 1.5
                time.sleep(min(4.0, max(0.8, delay)))
                continue
            if err.code == 404:
                raise HTTPException(404, "Пользователь Shikimori не найден или список скрыт.") from None
            raise HTTPException(502, f"Shikimori вернул ошибку ({err.code}). Попробуй позже.") from None
        except Exception:
            if attempt == 0:
                time.sleep(0.8)
                continue
            raise HTTPException(502, "Не удалось связаться с Shikimori. Попробуй позже.") from None


def _full_image_url(anime: Dict[str, Any]) -> str | None:
    image = anime.get("image")
    if not isinstance(image, dict):
        return None
    raw = image.get("original") or image.get("preview")
    if not isinstance(raw, str) or not raw.strip():
        return None
    if raw.startswith("http://") or raw.startswith("https://"):
        return raw
    return f"{SHIKIMORI_BASE}{raw}"


def get_anime_by_id(anime_id: int, force_refresh: bool = False) -> Optional[Dict[str, Any]]:
    """Fetches and caches (1h for ongoing, 24h for released) official Shikimori anime metadata by numeric ID."""
    if not isinstance(anime_id, int) or anime_id <= 0:
        return None
    now = time.monotonic()
    if not force_refresh:
        with _anime_cache_lock:
            cached = _anime_cache.get(anime_id)
            if cached:
                ttl = 3600 if cached[1].get("shiki_status") == "ongoing" else 24 * 3600
                if now - cached[0] < ttl:
                    return dict(cached[1])

    raw = _shiki_get(f"/api/animes/{anime_id}")
    if not isinstance(raw, dict) or not raw.get("id"):
        return None

    ru_title = (raw.get("russian") or "").strip()
    orig_title = (raw.get("name") or "").strip()
    title = ru_title or orig_title
    if not title:
        return None

    shiki_status = str(raw.get("status") or "").strip().lower()
    raw_total = raw.get("episodes")
    raw_aired = raw.get("episodes_aired")
    episodes_total = int(raw_total) if isinstance(raw_total, int) and raw_total > 0 else None
    episodes_aired = int(raw_aired) if isinstance(raw_aired, int) and raw_aired > 0 else 0
    if shiki_status == "released" and episodes_total and episodes_aired < episodes_total:
        episodes_aired = episodes_total
    if episodes_total is None and episodes_aired > 0:
        episodes_total = episodes_aired

    genres = [
        (g.get("russian") or g.get("name") or "").strip()
        for g in (raw.get("genres") or [])
        if isinstance(g, dict) and (g.get("russian") or g.get("name"))
    ]
    raw_score = raw.get("score")
    try:
        shiki_score = float(raw_score) if raw_score else None
    except (TypeError, ValueError):
        shiki_score = None

    info = {
        "shikimori_id": int(raw["id"]),
        "title": title,
        "original_title": orig_title,
        "total": episodes_total,
        "episodes_aired": episodes_aired,
        "shiki_status": shiki_status,
        "next_episode_at": raw.get("next_episode_at") or None,
        "image": _full_image_url(raw),
        "year": str(raw.get("aired_on") or "")[:4],
        "genres": genres[:8],
        "description": (raw.get("description") or "").strip(),
        "score": shiki_score if (shiki_score and 0 <= shiki_score <= 10) else None,
    }
    with _anime_cache_lock:
        if len(_anime_cache) >= 256:
            _anime_cache.pop(next(iter(_anime_cache)))
        _anime_cache[anime_id] = (now, info)
    return dict(info)


def get_anime_sequels(anime_id: int, force_refresh: bool = False) -> List[Dict[str, Any]]:
    """Returns official TV/ONA 'Sequel' relations for a Shikimori anime ID (24h in-memory cache)."""
    if not isinstance(anime_id, int) or anime_id <= 0:
        return []
    now = time.monotonic()
    if not force_refresh:
        with _related_cache_lock:
            cached = _related_cache.get(anime_id)
            if cached and (now - cached[0] < 24 * 3600):
                return [dict(item) for item in cached[1]]

    raw_list = _shiki_get(f"/api/animes/{anime_id}/related")
    sequels: List[Dict[str, Any]] = []
    if isinstance(raw_list, list):
        for rel in raw_list:
            if not isinstance(rel, dict):
                continue
            if str(rel.get("relation") or "").strip().lower() != "sequel":
                continue
            anime = rel.get("anime")
            if not isinstance(anime, dict) or not anime.get("id"):
                continue
            kind = str(anime.get("kind") or "").strip().lower()
            # Track real series seasons only (skip OVAs, specials, PVs, music videos)
            if kind not in ("tv", "ona"):
                continue

            ru_title = (anime.get("russian") or "").strip()
            orig_title = (anime.get("name") or "").strip()
            title = ru_title or orig_title
            if not title:
                continue

            shiki_status = str(anime.get("status") or "").strip().lower()
            raw_total = anime.get("episodes")
            raw_aired = anime.get("episodes_aired")
            episodes_total = int(raw_total) if isinstance(raw_total, int) and raw_total > 0 else None
            episodes_aired = int(raw_aired) if isinstance(raw_aired, int) and raw_aired > 0 else 0
            if shiki_status == "released" and episodes_total and episodes_aired < episodes_total:
                episodes_aired = episodes_total
            if episodes_total is None and episodes_aired > 0:
                episodes_total = episodes_aired

            sequels.append(
                {
                    "shikimori_id": int(anime["id"]),
                    "title": title,
                    "original_title": orig_title,
                    "kind": kind,
                    "shiki_status": shiki_status,
                    "aired_on": str(anime.get("aired_on") or "")[:10],
                    "released_on": str(anime.get("released_on") or "")[:10],
                    "total": episodes_total,
                    "episodes_aired": episodes_aired,
                    "image": _full_image_url(anime),
                }
            )

    with _related_cache_lock:
        if len(_related_cache) >= 512:
            _related_cache.pop(next(iter(_related_cache)))
        _related_cache[anime_id] = (now, sequels)
    return [dict(item) for item in sequels]


def get_user_anime_rates(username: str = "") -> Tuple[str, List[Dict[str, Any]]]:
    """Fetches public anime list for a Shikimori username (no OAuth required for public lists)."""
    nick = get_configured_username(username)
    if not nick:
        raise HTTPException(422, "Не указан ник Shikimori.")

    user = _shiki_get(f"/api/users/{urllib.parse.quote(nick)}?is_nickname=1")
    user_id = user.get("id")
    if not user_id:
        raise HTTPException(404, f"Пользователь Shikimori «{nick}» не найден.")

    # Paginate cleanly (up to 500 entries per page)
    all_rates: List[Dict[str, Any]] = []
    for page in range(1, 5):
        batch = _shiki_get(f"/api/users/{user_id}/anime_rates?limit=500&page={page}")
        if not isinstance(batch, list) or not batch:
            break
        all_rates.extend(batch)
        if len(batch) < 500:
            break

    normalized: List[Dict[str, Any]] = []
    for rate in all_rates:
        if not isinstance(rate, dict):
            continue
        shiki_status = str(rate.get("status") or "").strip().lower()
        fitpulse_status = STATUS_MAP.get(shiki_status)
        if not fitpulse_status:
            # Skip 'dropped' so it does not clutter the personal library.
            continue

        anime = rate.get("anime")
        if not isinstance(anime, dict) or not anime.get("id"):
            continue

        anime_id = int(anime["id"])
        ru_title = (anime.get("russian") or "").strip()
        orig_title = (anime.get("name") or "").strip()
        title = ru_title or orig_title
        if not title:
            continue

        episodes_total = anime.get("episodes") or anime.get("episodes_aired") or None
        if isinstance(episodes_total, int) and episodes_total <= 0:
            episodes_total = None

        episodes_watched = int(rate.get("episodes") or 0)
        if episodes_watched < 0:
            episodes_watched = 0
        if fitpulse_status == "finished" and episodes_total:
            episodes_watched = episodes_total
        elif episodes_total and episodes_watched > episodes_total:
            episodes_watched = episodes_total

        raw_score = rate.get("score")
        score = float(raw_score) if isinstance(raw_score, (int, float)) and raw_score > 0 else None

        normalized.append(
            {
                "shikimori_id": anime_id,
                "title": title,
                "original_title": orig_title,
                "status": fitpulse_status,
                "episodes": episodes_watched,
                "total": episodes_total,
                "score": score,
                "image": _full_image_url(anime),
                "year": str(anime.get("aired_on") or "")[:4],
            }
        )

    return nick, normalized
