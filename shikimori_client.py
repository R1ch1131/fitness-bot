"""Public Shikimori.io API client for syncing watched anime lists into FitPulse."""
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Tuple

from fastapi import HTTPException

SHIKIMORI_BASE = "https://shikimori.io"
DEFAULT_SHIKIMORI_USERNAME = "R1ch1131"
USER_AGENT = "FitPulse/1.0 (https://github.com/R1ch1131/fitness-bot)"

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
    url = f"{SHIKIMORI_BASE}{path}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as err:
        if err.code == 404:
            raise HTTPException(404, "Пользователь Shikimori не найден или список скрыт.") from None
        raise HTTPException(502, f"Shikimori вернул ошибку ({err.code}). Попробуй позже.") from None
    except Exception:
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
