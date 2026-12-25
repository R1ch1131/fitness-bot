"""Personal games and watchlist, independent of workout integrations."""
import json
import re
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from threading import RLock
from typing import Any, Dict, List, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, model_validator

from cloud_storage import CloudStorageError, get_cloud_data, set_cloud_data, is_cloud_configured
from config import DATA_DIR
from catalog import CatalogInfo


def _norm_title(text: str) -> str:
    return re.sub(r'[^a-zа-яё0-9]+', '', (text or '').lower())


class MediaInput(BaseModel):
    manual_playtime_minutes: int | None = Field(default=None, ge=0, le=60_000_000)
    catalog: CatalogInfo | None = None
    title: str = Field(min_length=1, max_length=200)
    kind: Literal['game', 'movie', 'series', 'anime']
    status: Literal['planned', 'active', 'finished'] = 'planned'
    progress: int = Field(default=0, ge=0)
    total: int | None = Field(default=None, gt=0)
    rating: float | None = Field(default=None, ge=0, le=10)
    notes: str = Field(default='', max_length=10000)
    cover_image: str | None = Field(default=None, max_length=3_000_000)

    @model_validator(mode='after')
    def normalize(self):
        from media_covers import normalize_cover
        if 'cover_image' in self.model_fields_set:
            self.cover_image = normalize_cover(self.cover_image)
        self.title = self.title.strip()
        if not self.title:
            raise ValueError('Укажи название')
        if self.kind == 'game':
            self.total = 100
            # The game UI uses status, not an editable percentage.
            if 'status' in self.model_fields_set:
                self.progress = 100 if self.status == 'finished' else 0
                return self
        elif self.kind == 'movie':
            self.total = None
            self.progress = 0
        if self.total is not None and self.progress > self.total:
            raise ValueError('Прогресс не может превышать общее количество')
        if self.status == 'finished' and self.total is not None:
            self.progress = self.total
        elif self.total is not None and self.progress == self.total:
            self.status = 'finished'
        elif self.progress > 0:
            self.status = 'active'
        return self


class EpisodeSyncInput(BaseModel):
    item_id: str | None = Field(default=None, max_length=100)
    shikimori_id: int | None = Field(default=None, gt=0, le=10_000_000)
    title: str = Field(default='', max_length=200)
    episode: int = Field(ge=1, le=5000)
    total: int | None = Field(default=None, gt=0, le=5000)
    cover_image: str | None = Field(default=None, max_length=2000)
    create_if_missing: bool = Field(default=True)
    force: bool = Field(default=False)
    force_new: bool = Field(default=False)


class MediaBackupItem(MediaInput):
    model_config = ConfigDict(extra='allow')
    id: str = Field(min_length=1, max_length=100)
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat(), max_length=100)
    updated_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat(), max_length=100)


class RestoreMediaInput(BaseModel):
    items: list[MediaBackupItem] = Field(max_length=5000)

    @model_validator(mode='after')
    def unique_ids(self):
        ids = [item.id for item in self.items]
        if len(set(ids)) != len(ids):
            raise ValueError('В резервной копии повторяются идентификаторы')
        return self


class MediaLibrary:
    def __init__(self, path: Path = DATA_DIR / 'media.json'):
        self.path = path
        self.lock = RLock()
        self.loaded = False
        self._snapshot = []

    @staticmethod
    def _validate_stored(items):
        if not isinstance(items, list) or any(not isinstance(item, dict) or not item.get('id') or item.get('kind') not in ('game', 'movie', 'series', 'anime') for item in items):
            raise HTTPException(503, 'Коллекция в хранилище повреждена. Изменения заблокированы, чтобы сохранить данные.')
        return items

    def _write_local(self, items):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix('.tmp')
        temporary.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding='utf-8')
        temporary.replace(self.path)

    def _read_cloud(self):
        try:
            return get_cloud_data('athlete_media', strict=is_cloud_configured())
        except CloudStorageError:
            raise HTTPException(503, 'Не удалось загрузить коллекцию из Upstash. Сохранённая копия не изменена. Повтори попытку позже.') from None

    def items(self):
        with self.lock:
            if self.loaded:
                return deepcopy(self._snapshot)
            cloud = self._read_cloud()
            if cloud is not None:
                items = self._validate_stored(cloud)
                try:
                    self._write_local(items)
                except OSError:
                    if not is_cloud_configured():
                        raise
            else:
                try:
                    items = self._validate_stored(json.loads(self.path.read_text(encoding='utf-8'))) if self.path.exists() else []
                except (OSError, ValueError):
                    raise HTTPException(503, 'Не удалось прочитать локальную коллекцию. Восстанови резервную копию.') from None
                # Migrate existing local entries only after a confirmed missing Redis key.
                if items and is_cloud_configured() and not set_cloud_data('athlete_media', items):
                    raise HTTPException(503, 'Не удалось перенести коллекцию в Upstash. Локальная копия сохранена; повтори попытку.')
            self._snapshot = deepcopy(items)
            self.loaded = True
            return deepcopy(items)

    def _save(self, items):
        # Confirm the same Redis used by books before reporting a successful mutation.
        cloud_saved = set_cloud_data('athlete_media', items)
        if is_cloud_configured() and not cloud_saved:
            raise HTTPException(503, 'Upstash не подтвердил сохранение. Изменение не применено — повтори попытку. Данные формы сохранены.')
        try:
            self._write_local(items)
        except OSError:
            if not is_cloud_configured():
                raise HTTPException(503, 'Не удалось сохранить коллекцию на сервере. Изменение не применено.') from None
        self._snapshot = deepcopy(items)
        self.loaded = True

    def storage_status(self):
        if not is_cloud_configured():
            return {'backend': 'local', 'state': 'not_configured', 'message': 'Upstash не подключён. На Render данные могут потеряться при обновлении. Скачай резервную копию.'}
        cloud = self._read_cloud()
        if cloud is not None:
            self._validate_stored(cloud)
        return {'backend': 'upstash', 'state': 'verified', 'count': len(cloud or []), 'message': 'Upstash отвечает. Сохранение изменений подтверждается базой.'}

    def restore(self, value: RestoreMediaInput):
        with self.lock:
            # A restore is explicit, but must not overwrite a temporarily unreachable cloud.
            self._read_cloud()
            items = [item.model_dump() for item in value.items]
            self._save(items)
            return {'items': items}

    def save(self, value: MediaInput, item_id: str | None = None):
        with self.lock:
            items = self.items()
            old = next((item for item in items if item['id'] == item_id), None)
            if item_id is not None and old is None:
                raise HTTPException(404, 'Запись не найдена')
            now = datetime.now(timezone.utc).isoformat()
            item = {**(old or {}), **value.model_dump(), 'id': item_id or str(uuid4()),
                    'created_at': old['created_at'] if old else now, 'updated_at': now}
            if old and ('manual_playtime_minutes' not in value.model_fields_set or old.get('steam_appid')):
                item['manual_playtime_minutes'] = old.get('manual_playtime_minutes')
            if value.kind != 'game':
                item['manual_playtime_minutes'] = None
            if old and 'cover_image' not in value.model_fields_set:
                item['cover_image'] = old.get('cover_image')
            if old and 'catalog' not in value.model_fields_set:
                item['catalog'] = old.get('catalog')
            if value.kind != 'game':
                item = {key: val for key, val in item.items() if not key.startswith('steam_')}
            # When advancing anime episodes, check if Shikimori updated the total episode count (e.g. ongoing anime).
            if old and value.kind == 'anime' and int(value.progress or 0) > int(old.get('progress') or 0):
                shiki_id = item.get('shikimori_id')
                if not shiki_id and isinstance(item.get('catalog'), dict) and item['catalog'].get('source') == 'Shikimori':
                    try:
                        shiki_id = int(item['catalog'].get('external_id'))
                    except (TypeError, ValueError):
                        shiki_id = None
                if shiki_id:
                    try:
                        from shikimori_client import get_anime_by_id
                        old_total = int(item.get('total') or 0)
                        near_end = old_total > 0 and int(item.get('progress') or 0) >= old_total
                        meta = get_anime_by_id(int(shiki_id), force_refresh=near_end)
                        if meta:
                            fresh_total = max(int(meta.get('total') or 0), int(meta.get('episodes_aired') or 0))
                            if fresh_total > old_total:
                                item['total'] = fresh_total
                                if int(item.get('progress') or 0) < fresh_total:
                                    item['status'] = 'active'
                    except Exception:
                        pass
            items = [item if entry['id'] == item_id else entry for entry in items] if old else [*items, item]
            self._save(items)
            return {'items': items}

    def sync_steam(self, steam_id, games):
        with self.lock:
            items = self.items()
            added = updated = 0
            now = datetime.now(timezone.utc).isoformat()
            for game in games:
                existing = next((item for item in items if item['kind'] == 'game'
                                 and item.get('steam_appid') == game['appid']
                                 and item.get('steam_id') == steam_id), None)
                if existing is None:
                    # Link a single manually added game without resetting its personal fields.
                    matches = [item for item in items if item['kind'] == 'game'
                               and not item.get('steam_appid')
                               and item['title'].strip().casefold() == game['name'].casefold()]
                    existing = matches[0] if len(matches) == 1 else None
                if existing is None:
                    existing = {**MediaInput(title=game['name'], kind='game', status='active').model_dump(),
                                'id': str(uuid4()), 'created_at': now}
                    items.append(existing)
                    added += 1
                else:
                    updated += 1
                existing.update(steam_appid=game['appid'], steam_id=steam_id,
                                steam_playtime_minutes=game['minutes'], steam_synced_at=now, updated_at=now)
                if 'rtime_last_played' in game:
                    existing['steam_last_played'] = game['rtime_last_played']
                if 'playtime_2weeks' in game:
                    existing['steam_recent_minutes'] = game['playtime_2weeks']
            if games:
                self._save(items)
            return {'items': items, 'steam_sync': {'added': added, 'updated': updated, 'matched': len(games)}}

    def sync_shikimori(self, username: str, entries: list):
        """Safely merges Shikimori anime rates without deleting manual entries or overwriting notes/covers."""
        with self.lock:
            items = self.items()
            added = updated = 0
            now = datetime.now(timezone.utc).isoformat()
            for entry in entries:
                shiki_id = entry['shikimori_id']
                names = {
                    n.strip().casefold()
                    for n in (entry.get('title') or '', entry.get('original_title') or '')
                    if n and n.strip()
                }
                existing = next(
                    (
                        item
                        for item in items
                        if item['kind'] == 'anime'
                        and (
                            item.get('shikimori_id') == shiki_id
                            or (
                                isinstance(item.get('catalog'), dict)
                                and item['catalog'].get('source') == 'Shikimori'
                                and str(item['catalog'].get('external_id')) == str(shiki_id)
                            )
                        )
                    ),
                    None,
                )
                if existing is None and names:
                    matches = [
                        item
                        for item in items
                        if item['kind'] == 'anime'
                        and not item.get('shikimori_id')
                        and (
                            item['title'].strip().casefold() in names
                            or (
                                isinstance(item.get('catalog'), dict)
                                and str(item['catalog'].get('original_title') or '').strip().casefold() in names
                            )
                        )
                    ]
                    existing = matches[0] if len(matches) == 1 else None

                total = entry.get('total')
                status = entry['status']
                progress = entry['episodes']

                if existing is None:
                    catalog_obj = {
                        'source': 'Shikimori',
                        'external_id': str(shiki_id),
                        'title': entry['title'],
                        'original_title': entry.get('original_title') or '',
                        'image': entry.get('image'),
                        'year': entry.get('year') or '',
                        'episodes': total,
                    }
                    new_item = {
                        **MediaInput(
                            title=entry['title'],
                            kind='anime',
                            status=status,
                            progress=progress,
                            total=total,
                            rating=entry.get('score'),
                            cover_image=entry.get('image'),
                            catalog=CatalogInfo(**catalog_obj),
                        ).model_dump(),
                        'id': str(uuid4()),
                        'created_at': now,
                        'updated_at': now,
                        'shikimori_id': shiki_id,
                        'shikimori_username': username,
                        'shikimori_synced_at': now,
                    }
                    items.append(new_item)
                    added += 1
                else:
                    # Merge progress/status without clobbering manual notes, custom cover, or FitPulse rating.
                    merged_total = total or existing.get('total')
                    merged_progress = progress
                    if status == 'finished' and merged_total:
                        merged_progress = merged_total
                    elif existing.get('status') == 'active' and status == 'active':
                        merged_progress = max(int(existing.get('progress') or 0), progress)
                    if merged_total and merged_progress > merged_total:
                        merged_progress = merged_total

                    existing['shikimori_id'] = shiki_id
                    existing['shikimori_username'] = username
                    existing['shikimori_synced_at'] = now
                    existing['status'] = status
                    existing['progress'] = merged_progress
                    if merged_total:
                        existing['total'] = merged_total
                    if existing.get('rating') is None and entry.get('score') is not None:
                        existing['rating'] = entry['score']
                    if not existing.get('cover_image') and not (isinstance(existing.get('catalog'), dict) and existing['catalog'].get('image')) and entry.get('image'):
                        existing['cover_image'] = entry['image']
                    existing['updated_at'] = now
                    updated += 1

            if entries:
                self._save(items)
            return {
                'items': items,
                'shikimori_sync': {
                    'username': username,
                    'added': added,
                    'updated': updated,
                    'matched': len(entries),
                },
            }

    def sync_anime_episode(self, payload: EpisodeSyncInput):
        """Records a watched anime episode from browser extension without overwriting manual notes/rating/cover."""
        import unicodedata
        def _norm(text: str) -> str:
            return ''.join(c for c in unicodedata.normalize('NFKC', text).casefold() if c.isalnum())

        shiki_meta = None
        if payload.shikimori_id:
            try:
                from shikimori_client import get_anime_by_id
                shiki_meta = get_anime_by_id(payload.shikimori_id)
            except Exception as err:
                print(f'[Shikimori] Lookup {payload.shikimori_id} note: {type(err).__name__}')

        with self.lock:
            items = self.items()
            now = datetime.now(timezone.utc).isoformat()
            clean_title = (
                (shiki_meta.get('title') if shiki_meta else '')
                or payload.title.strip()
            ).strip()
            target_norms = {
                _norm(t)
                for t in (
                    clean_title,
                    shiki_meta.get('original_title', '') if shiki_meta else '',
                    payload.title.strip(),
                )
                if t and _norm(t) not in {'', 'yanima', 'yanimaplayer', 'player', 'плеер', 'главная'}
            }

            if not payload.item_id and not payload.shikimori_id and not target_norms:
                raise HTTPException(422, 'Не удалось определить название аниме со страницы плеера.')

            existing = None
            if payload.item_id and not payload.force_new:
                existing = next((item for item in items if item['id'] == payload.item_id and item['kind'] == 'anime'), None)

            if existing is None and payload.shikimori_id:
                existing = next(
                    (
                        item
                        for item in items
                        if item['kind'] == 'anime'
                        and (
                            item.get('shikimori_id') == payload.shikimori_id
                            or (
                                isinstance(item.get('catalog'), dict)
                                and item['catalog'].get('source') == 'Shikimori'
                                and str(item['catalog'].get('external_id')) == str(payload.shikimori_id)
                            )
                        )
                    ),
                    None,
                )

            if existing is None and not payload.force_new and target_norms:
                for item in items:
                    if item['kind'] != 'anime':
                        continue
                    # Never collide two different Shikimori IDs (e.g. Season 1 vs Season 2).
                    if payload.shikimori_id and item.get('shikimori_id') and int(item['shikimori_id']) != int(payload.shikimori_id):
                        continue
                    candidates = [_norm(item['title'])]
                    cat = item.get('catalog')
                    if isinstance(cat, dict):
                        if cat.get('title'):
                            candidates.append(_norm(str(cat['title'])))
                        if cat.get('original_title'):
                            candidates.append(_norm(str(cat['original_title'])))
                    candidates = [c for c in candidates if c]
                    # Strict exact normalized match only so "Black Clover 2" never merges into "Black Clover".
                    if any(t == c for t in target_norms for c in candidates):
                        existing = item
                        break

            resolved_total = (shiki_meta.get('total') if shiki_meta else None) or payload.total
            raw_cover = (shiki_meta.get('image') if shiki_meta else None) or payload.cover_image
            resolved_cover = None
            if raw_cover:
                try:
                    from media_covers import normalize_cover
                    resolved_cover = normalize_cover(raw_cover)
                except ValueError:
                    resolved_cover = None

            if existing is None:
                if not payload.create_if_missing or not clean_title:
                    raise HTTPException(404, f'Аниме «{clean_title or payload.shikimori_id}» не найдено в FitPulse.')
                total = resolved_total
                progress = min(payload.episode, total) if total else payload.episode
                status = 'finished' if (total and progress >= total) else 'active'
                catalog_obj = (
                    CatalogInfo(
                        source='Shikimori',
                        external_id=str(shiki_meta['shikimori_id']),
                        title=shiki_meta['title'],
                        original_title=shiki_meta.get('original_title') or '',
                        image=shiki_meta.get('image'),
                        year=shiki_meta.get('year') or '',
                        genres=shiki_meta.get('genres') or [],
                        description=shiki_meta.get('description') or '',
                        episodes=shiki_meta.get('total'),
                        score=shiki_meta.get('score'),
                    )
                    if shiki_meta
                    else None
                )
                new_item = {
                    **MediaInput(
                        title=clean_title,
                        kind='anime',
                        status=status,
                        progress=progress,
                        total=total,
                        cover_image=resolved_cover,
                        catalog=catalog_obj,
                    ).model_dump(),
                    'id': str(uuid4()),
                    'created_at': now,
                    'updated_at': now,
                    **({'shikimori_id': payload.shikimori_id} if payload.shikimori_id else {}),
                }
                items.append(new_item)
                self._save(items)
                return {'status': 'ok', 'action': 'added', 'item': new_item}

            old_progress = int(existing.get('progress') or 0)
            old_total = int(existing.get('total') or 0)
            # Refresh Shikimori total if user reached or passed the previously saved total (e.g. new episodes aired).
            shiki_id_for_refresh = payload.shikimori_id or existing.get('shikimori_id')
            if shiki_id_for_refresh and (old_total == 0 or payload.episode >= old_total):
                try:
                    from shikimori_client import get_anime_by_id
                    fresh_meta = get_anime_by_id(int(shiki_id_for_refresh), force_refresh=True)
                    if fresh_meta:
                        shiki_meta = fresh_meta
                except Exception:
                    pass

            fresh_meta_total = max(
                int((shiki_meta or {}).get('total') or 0),
                int((shiki_meta or {}).get('episodes_aired') or 0),
                int(payload.total or 0),
            )
            merged_total = max(old_total, fresh_meta_total) or None
            next_progress = payload.episode if payload.force else max(old_progress, payload.episode)
            if merged_total and next_progress > merged_total:
                merged_total = next_progress

            is_still_ongoing = (shiki_meta or {}).get('shiki_status') == 'ongoing'
            next_status = existing.get('status', 'active')
            if merged_total and next_progress >= merged_total and not is_still_ongoing:
                next_status = 'finished'
            elif next_status == 'planned' or (merged_total and next_progress < merged_total):
                next_status = 'active'
            elif payload.force and next_status == 'finished' and (not merged_total or next_progress < merged_total):
                next_status = 'active'

            changed = (
                next_progress != old_progress
                or merged_total != existing.get('total')
                or next_status != existing.get('status')
                or (payload.shikimori_id and existing.get('shikimori_id') != payload.shikimori_id)
            )
            if not existing.get('cover_image') and not (isinstance(existing.get('catalog'), dict) and existing['catalog'].get('image')) and resolved_cover:
                existing['cover_image'] = resolved_cover
                changed = True

            if changed:
                existing['progress'] = next_progress
                existing['total'] = merged_total
                existing['status'] = next_status
                if payload.shikimori_id:
                    existing['shikimori_id'] = payload.shikimori_id
                existing['updated_at'] = now
                self._save(items)
                return {'status': 'ok', 'action': 'updated', 'item': existing}

            return {'status': 'ok', 'action': 'unchanged', 'item': existing}

    def _parse_iso_date(self, raw: Any):
        from datetime import date
        text = str(raw or '').strip()[:10]
        if len(text) != 10:
            return None
        try:
            return date.fromisoformat(text)
        except ValueError:
            return None

    def _is_fresh_sequel(self, seq: Dict[str, Any], today) -> bool:
        status = str(seq.get('shiki_status') or '').strip().lower()
        aired = int(seq.get('episodes_aired') or 0)
        if aired < 1 or status not in ('ongoing', 'released'):
            return False
        if status == 'ongoing':
            return True
        # For newly released full-drop seasons (e.g. Netflix/ONA), show only if aired/released within 180 days
        ref_d = self._parse_iso_date(seq.get('released_on')) or self._parse_iso_date(seq.get('aired_on'))
        if not ref_d:
            return False
        delta = (today - ref_d).days
        return -7 <= delta <= 180

    def _refresh_sequel_cache(self, parent_shiki_ids: List[int]) -> Dict[str, Any]:
        """Refreshes 24h-cached Shikimori /related sequel mappings politely in Upstash/local storage."""
        import time
        from notification_settings import _read, _write
        from shikimori_client import get_anime_sequels

        cache_lock = getattr(self, '_sequel_refresh_lock', None)
        if cache_lock is None:
            cache_lock = RLock()
            self._sequel_refresh_lock = cache_lock

        with cache_lock:
            cache = _read('anime_related_cache', {})
            if not isinstance(cache, dict):
                cache = {}

            now_ts = time.time()
            ttl_sec = 24 * 3600
            stale_ids = []
            for sid in parent_shiki_ids:
                entry = cache.get(str(sid))
                checked_at = float(entry.get('checked_at') or 0) if isinstance(entry, dict) else 0.0
                if now_ts - checked_at >= ttl_sec:
                    stale_ids.append(sid)

            dirty = False
            # Cap per sweep so we never burst Shikimori API
            for sid in stale_ids[:40]:
                try:
                    sequels = get_anime_sequels(int(sid))
                    cache[str(sid)] = {
                        'checked_at': now_ts,
                        'sequels': sequels,
                    }
                    dirty = True
                except Exception:
                    continue

            # Prune entries no longer in library if cache gets large
            valid_keys = {str(sid) for sid in parent_shiki_ids}
            if len(cache) > len(valid_keys) + 40:
                cache = {k: v for k, v in cache.items() if k in valid_keys}
                dirty = True

            if dirty:
                try:
                    _write('anime_related_cache', cache)
                except Exception as err:
                    print(f'[AnimeSequels] Cache write note: {type(err).__name__}')
            return cache

    def anime_release_updates(self, *, refresh_sequels: bool = False):
        """Checks tracked Shikimori-linked anime for newly aired episodes AND fresh sequels of finished anime."""
        import threading
        import time
        from datetime import datetime, timedelta, timezone
        from notification_settings import _read
        from shikimori_client import get_anime_by_id

        items = self.items()
        updates = []
        seen_shiki_ids = set()

        active_or_finished_ids = set()
        active_or_finished_norms = set()
        finished_parents: List[tuple] = []

        for item in items:
            if item.get('kind') != 'anime':
                continue
            shiki_id = item.get('shikimori_id')
            if not shiki_id and isinstance(item.get('catalog'), dict) and item['catalog'].get('source') == 'Shikimori':
                try:
                    shiki_id = int(item['catalog'].get('external_id'))
                except (TypeError, ValueError):
                    shiki_id = None

            status = item.get('status', 'planned')
            watched = int(item.get('progress') or 0)
            if status in ('active', 'finished') or watched > 0:
                if shiki_id:
                    active_or_finished_ids.add(int(shiki_id))
                for candidate_name in (
                    item.get('title'),
                    (item.get('catalog') or {}).get('title') if isinstance(item.get('catalog'), dict) else None,
                    (item.get('catalog') or {}).get('original_title') if isinstance(item.get('catalog'), dict) else None,
                ):
                    nt = _norm_title(candidate_name or '')
                    if len(nt) >= 2:
                        active_or_finished_norms.add(nt)

            if status == 'finished' and shiki_id:
                finished_parents.append((int(shiki_id), item.get('title') or ''))

            if not shiki_id:
                continue

            # Track active anime and any anime with progress > 0 (catches ongoings paused at latest episode)
            if status == 'planned' or (status == 'finished' and watched <= 0):
                continue

            try:
                meta = get_anime_by_id(int(shiki_id))
            except Exception:
                continue
            if not meta:
                continue

            aired = int(meta.get('episodes_aired') or 0)
            is_ongoing = meta.get('shiki_status') == 'ongoing'
            if not is_ongoing and status == 'finished':
                continue
            if aired <= watched:
                continue

            next_ep = watched + 1
            cover = (
                item.get('cover_image')
                or (item.get('catalog', {}) or {}).get('image')
                or meta.get('image')
            )
            seen_shiki_ids.add(int(shiki_id))
            updates.append(
                {
                    'id': item['id'],
                    'shikimori_id': int(shiki_id),
                    'title': item['title'],
                    'watched': watched,
                    'aired': aired,
                    'total': meta.get('total') or item.get('total'),
                    'next_episode': next_ep,
                    'unwatched_count': aired - watched,
                    'is_ongoing': is_ongoing,
                    'is_new_season': False,
                    'parent_title': None,
                    'next_episode_at': meta.get('next_episode_at'),
                    'cover_image': cover,
                    'play_url': f'https://yanima.space/play/{int(shiki_id)}?episode={next_ep}',
                }
            )

        # Part B: Check official Shikimori 'Sequel' relations of finished anime (24h cached)
        if finished_parents:
            parent_ids = [sid for sid, _ in finished_parents]
            if refresh_sequels:
                related_cache = self._refresh_sequel_cache(parent_ids)
            else:
                related_cache = _read('anime_related_cache', {})
                if not isinstance(related_cache, dict):
                    related_cache = {}
                now_ts = time.time()
                has_stale = any(
                    not isinstance(related_cache.get(str(sid)), dict)
                    or (now_ts - float(related_cache[str(sid)].get('checked_at') or 0) >= 24 * 3600)
                    for sid in parent_ids
                )
                if has_stale and not getattr(self, '_sequel_bg_running', False):
                    self._sequel_bg_running = True
                    def _bg_refresh(ids_copy):
                        try:
                            self._refresh_sequel_cache(ids_copy)
                        finally:
                            self._sequel_bg_running = False
                    threading.Thread(target=_bg_refresh, args=(list(parent_ids),), daemon=True, name='shiki-sequels').start()

            today = datetime.now(timezone(timedelta(hours=6))).date()
            for parent_sid, parent_title in finished_parents:
                entry = related_cache.get(str(parent_sid))
                if not isinstance(entry, dict):
                    continue
                for seq in entry.get('sequels') or []:
                    if not isinstance(seq, dict) or not seq.get('shikimori_id'):
                        continue
                    seq_id = int(seq['shikimori_id'])
                    if seq_id in active_or_finished_ids or seq_id in seen_shiki_ids:
                        continue
                    seq_title_norm = _norm_title(seq.get('title') or '')
                    seq_orig_norm = _norm_title(seq.get('original_title') or '')
                    if (seq_title_norm and seq_title_norm in active_or_finished_norms) or (
                        seq_orig_norm and seq_orig_norm in active_or_finished_norms
                    ):
                        continue

                    # Refresh live episode count for airing/recently-aired sequel (1h cached per anime)
                    live_seq = dict(seq)
                    if live_seq.get('shiki_status') in ('ongoing', 'anons'):
                        try:
                            fresh_meta = get_anime_by_id(seq_id)
                            if fresh_meta:
                                live_seq['shiki_status'] = fresh_meta.get('shiki_status') or live_seq.get('shiki_status')
                                live_seq['episodes_aired'] = int(fresh_meta.get('episodes_aired') or 0)
                                live_seq['total'] = fresh_meta.get('total') or live_seq.get('total')
                                live_seq['next_episode_at'] = fresh_meta.get('next_episode_at')
                                if fresh_meta.get('image'):
                                    live_seq['image'] = fresh_meta['image']
                        except Exception:
                            pass

                    if not self._is_fresh_sequel(live_seq, today):
                        continue

                    aired = int(live_seq.get('episodes_aired') or 0)
                    seen_shiki_ids.add(seq_id)
                    updates.append(
                        {
                            'id': f'sequel-{seq_id}',
                            'shikimori_id': seq_id,
                            'title': live_seq['title'],
                            'watched': 0,
                            'aired': aired,
                            'total': live_seq.get('total'),
                            'next_episode': 1,
                            'unwatched_count': aired,
                            'is_ongoing': True,
                            'is_new_season': True,
                            'parent_title': parent_title,
                            'next_episode_at': live_seq.get('next_episode_at'),
                            'cover_image': live_seq.get('image'),
                            'play_url': f'https://yanima.space/play/{seq_id}?episode=1',
                        }
                    )

        updates.sort(key=lambda u: (0 if u.get('is_new_season') else 1, 0 if u['is_ongoing'] else 1, -u['unwatched_count'], u['title']))
        return {'updates': updates}

    def dispatch_anime_release_notifications(self) -> int:
        """Sends one Telegram notification per newly aired episode or fresh sequel season."""
        from notification_settings import _read, _write
        from telegram_bot import send_notification as send_telegram_notification

        result = self.anime_release_updates(refresh_sequels=True)
        ongoing_updates = [u for u in result.get('updates', []) if u.get('is_ongoing') or u.get('is_new_season')]
        if not ongoing_updates:
            return 0

        notified = _read('anime_release_notified', {})
        if not isinstance(notified, dict):
            notified = {}

        sent_count = 0
        dirty = False
        for u in ongoing_updates:
            key = str(u['shikimori_id'])
            last_aired_notified = int(notified.get(key) or 0)
            if u['aired'] <= last_aired_notified:
                continue

            if u.get('is_new_season'):
                parent_part = f"Продолжение «{u['parent_title']}» — " if u.get('parent_title') else ""
                ep_text = f"вышла {u['aired']} серия" if u['aired'] == 1 else f"уже доступно {u['aired']} сер."
                title = f"🆕 Новый сезон: {u['title']}"
                body = (
                    f"{parent_part}{ep_text}!\n"
                    f"▶ Смотреть с 1 серии на Yanima: {u['play_url']}"
                )
            else:
                if u['unwatched_count'] == 1:
                    ep_text = f"Вышла {u['aired']} серия"
                else:
                    ep_text = f"Вышли новые серии ({u['next_episode']}–{u['aired']} сер.)"
                title = f"🎬 {u['title']}"
                body = (
                    f"{ep_text} · у тебя просмотрено {u['watched']}.\n"
                    f"▶ Смотреть на Yanima: {u['play_url']}"
                )

            sent = send_telegram_notification(title, body, tag=f"anime-{key}-{u['aired']}")
            if sent:
                notified[key] = u['aired']
                dirty = True
                sent_count += 1

        if dirty:
            try:
                _write('anime_release_notified', notified)
            except Exception as err:
                print(f'[AnimeReleases] State save note: {type(err).__name__}')
        return sent_count

    def delete(self, item_id: str):
        with self.lock:
            items = self.items()
            if not any(item['id'] == item_id for item in items):
                raise HTTPException(404, 'Запись не найдена')
            items = [item for item in items if item['id'] != item_id]
            self._save(items)
            return {'items': items}

    def game_details(self, item_id):
        from steam_details import get_game_details
        item = next((item for item in self.items() if item['id'] == item_id), None)
        if not item or item['kind'] != 'game' or not item.get('steam_appid'):
            raise HTTPException(404, 'Для этой записи нет данных Steam')
        result = get_game_details(item['steam_appid'], item.get('steam_id', ''))
        # Keep a small summary for library cards; full achievement lists stay cached.
        with self.lock:
            items = self.items()
            current = next((entry for entry in items if entry['id'] == item_id), None)
            if current and current.get('steam_appid') == item['steam_appid'] and current.get('steam_id') == item.get('steam_id'):
                summary = {}
                if result['store']:
                    summary['steam_header_image'] = result['store']['header_image']
                    summary['steam_genres'] = result['store']['genres']
                achievement = result['achievements']
                if achievement['state'] == 'ready':
                    summary['steam_achievements'] = {key: achievement[key] for key in ('unlocked', 'total')}
                if any(current.get(key) != value for key, value in summary.items()):
                    current.update(summary)
                    self._save(items)
        return result


library = MediaLibrary()
router = APIRouter(prefix='/api/media', tags=['media'])


@router.get('')
def list_media():
    return {'items': library.items(), 'storage': {'backend': 'upstash' if is_cloud_configured() else 'local', 'state': 'configured' if is_cloud_configured() else 'not_configured'}}


@router.post('')
def create_media(value: MediaInput):
    return library.save(value)


@router.get('/covers')
def search_covers(title: str = Query(min_length=2, max_length=200)):
    from media_covers import find_covers
    return find_covers(title)


@router.get('/storage')
def storage_status():
    return library.storage_status()


@router.post('/restore')
def restore_media(value: RestoreMediaInput):
    return library.restore(value)


@router.post('/steam/sync')
def sync_steam():
    from steam_client import get_played_games
    steam_id, games = get_played_games()
    return library.sync_steam(steam_id, games)


@router.post('/shikimori/sync')
def sync_shikimori(username: str = Query(default='', max_length=100)):
    from shikimori_client import get_user_anime_rates
    nick, entries = get_user_anime_rates(username)
    return library.sync_shikimori(nick, entries)


@router.get('/shikimori/anime/{anime_id}')
def resolve_shikimori_anime(anime_id: int):
    from shikimori_client import get_anime_by_id
    info = get_anime_by_id(anime_id)
    if not info:
        raise HTTPException(404, 'Аниме не найдено в Shikimori')
    return info


@router.post('/anime/episode')
def sync_anime_episode(value: EpisodeSyncInput):
    return library.sync_anime_episode(value)


@router.get('/anime/updates')
def get_anime_updates():
    return library.anime_release_updates()


@router.put('/{item_id}')
def update_media(item_id: str, value: MediaInput):
    return library.save(value, item_id)


@router.get('/{item_id}/details')
def game_details(item_id: str):
    return library.game_details(item_id)


@router.delete('/{item_id}')
def delete_media(item_id: str):
    return library.delete(item_id)
