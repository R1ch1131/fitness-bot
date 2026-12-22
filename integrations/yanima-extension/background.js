const DEFAULT_SERVER = 'https://fitness-bot-9f8m.onrender.com';

async function getConfig() {
  const data = await chrome.storage.local.get({
    serverUrl: DEFAULT_SERVER,
    apiToken: '',
    autoSync: true,
    syncedKeys: {},
    pageBindings: {},
    cachedAnimeList: [],
    cachedAnimeUpdates: [],
    lastSynced: null,
  });
  return {
    serverUrl: (data.serverUrl || DEFAULT_SERVER).replace(/\/+$/, ''),
    apiToken: (data.apiToken || '').trim(),
    autoSync: data.autoSync !== false,
    syncedKeys: data.syncedKeys || {},
    pageBindings: data.pageBindings || {},
    cachedAnimeList: Array.isArray(data.cachedAnimeList) ? data.cachedAnimeList : [],
    cachedAnimeUpdates: Array.isArray(data.cachedAnimeUpdates) ? data.cachedAnimeUpdates : [],
    lastSynced: data.lastSynced || null,
  };
}

function buildHeaders(cfg, extra = {}) {
  const headers = { Accept: 'application/json', ...extra };
  if (cfg.apiToken) {
    headers.Authorization = `Bearer ${cfg.apiToken}`;
  }
  return headers;
}

async function fetchFitPulseAnimeList() {
  const cfg = await getConfig();
  try {
    const res = await fetch(`${cfg.serverUrl}/api/media`, {
      method: 'GET',
      headers: buildHeaders(cfg),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok || !Array.isArray(json?.items)) {
      return cfg.cachedAnimeList;
    }
    const animeList = json.items
      .filter((it) => it && it.kind === 'anime')
      .map((it) => ({
        id: it.id,
        shikimori_id: it.shikimori_id || (it.catalog?.source === 'Shikimori' ? Number(it.catalog?.external_id) || null : null),
        title: it.title,
        original_title: it.catalog?.original_title || '',
        catalog_title: it.catalog?.title || '',
        status: it.status,
        progress: Number(it.progress || 0),
        total: it.total != null ? Number(it.total) : null,
      }))
      .sort((a, b) => {
        const p = { active: 0, planned: 1, finished: 2 };
        return (p[a.status] ?? 9) - (p[b.status] ?? 9) || a.title.localeCompare(b.title, 'ru');
      });

    await chrome.storage.local.set({ cachedAnimeList: animeList });
    return animeList;
  } catch {
    return cfg.cachedAnimeList;
  }
}

async function savePageBinding(pageKey, itemId) {
  const cfg = await getConfig();
  const next = { ...cfg.pageBindings };
  if (itemId) next[pageKey] = itemId;
  else delete next[pageKey];
  await chrome.storage.local.set({ pageBindings: next });
  return next;
}

async function resolveShikimoriAnime(shikimoriId) {
  const idNum = Number(shikimoriId);
  if (!Number.isFinite(idNum) || idNum <= 0) return null;
  const cacheKey = `shiki_meta_${idNum}`;
  const stored = await chrome.storage.local.get(cacheKey);
  if (stored[cacheKey]) return stored[cacheKey];

  const cfg = await getConfig();
  try {
    const res = await fetch(`${cfg.serverUrl}/api/media/shikimori/anime/${idNum}`, {
      headers: buildHeaders(cfg),
    });
    if (!res.ok) return null;
    const info = await res.json();
    if (info && info.title) {
      await chrome.storage.local.set({ [cacheKey]: info });
      return info;
    }
  } catch {
    // Non-fatal
  }
  return null;
}

async function fetchAnimeUpdates(force = false) {
  const stored = await chrome.storage.local.get({
    cachedAnimeUpdates: [],
    cachedAnimeUpdatesAt: 0,
  });
  const now = Date.now();
  if (!force && stored.cachedAnimeUpdatesAt && now - stored.cachedAnimeUpdatesAt < 10 * 60_000) {
    return stored.cachedAnimeUpdates || [];
  }

  const cfg = await getConfig();
  try {
    const res = await fetch(`${cfg.serverUrl}/api/media/anime/updates`, {
      headers: buildHeaders(cfg),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (res.ok && Array.isArray(json?.updates)) {
      await chrome.storage.local.set({
        cachedAnimeUpdates: json.updates,
        cachedAnimeUpdatesAt: now,
      });
      return json.updates;
    }
  } catch {
    // Fall back to cache
  }
  return stored.cachedAnimeUpdates || [];
}

async function sendEpisodeToFitPulse(payload) {
  const cfg = await getConfig();
  const res = await fetch(`${cfg.serverUrl}/api/media/anime/episode`, {
    method: 'POST',
    headers: buildHeaders(cfg, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      item_id: payload.itemId || null,
      shikimori_id: payload.shikimoriId ? Number(payload.shikimoriId) : null,
      title: payload.title || '',
      episode: Number(payload.episode),
      total: payload.total ? Number(payload.total) : null,
      cover_image: payload.coverImage || null,
      create_if_missing: Boolean(payload.createIfMissing),
      force: Boolean(payload.force),
      force_new: Boolean(payload.forceNew),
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

  const savedItem = json?.item;
  const key = `${(savedItem?.id || payload.itemId || payload.title).toString().toLowerCase()}::${payload.episode}`;
  const nextSynced = { ...cfg.syncedKeys, [key]: Date.now() };
  const entries = Object.entries(nextSynced).sort((a, b) => b[1] - a[1]).slice(0, 200);
  const lastSynced = {
    itemId: savedItem?.id || payload.itemId || null,
    title: savedItem?.title || payload.title,
    episode: Number(savedItem?.progress ?? payload.episode),
    total: savedItem?.total ?? payload.total ?? null,
    action: json?.action || 'updated',
    at: new Date().toISOString(),
  };

  // Update cached anime progress right away
  let updatedList = cfg.cachedAnimeList;
  if (savedItem?.id) {
    const exists = updatedList.some((a) => a.id === savedItem.id);
    if (exists) {
      updatedList = updatedList.map((a) =>
        a.id === savedItem.id
          ? { ...a, progress: Number(savedItem.progress || 0), total: savedItem.total ?? a.total, status: savedItem.status }
          : a
      );
    } else {
      updatedList = [
        {
          id: savedItem.id,
          title: savedItem.title,
          original_title: savedItem.catalog?.original_title || '',
          catalog_title: savedItem.catalog?.title || '',
          status: savedItem.status,
          progress: Number(savedItem.progress || 0),
          total: savedItem.total ?? null,
        },
        ...updatedList,
      ];
    }
  }

  await chrome.storage.local.set({
    syncedKeys: Object.fromEntries(entries),
    lastSynced,
    cachedAnimeList: updatedList,
  });

  return { ok: true, action: json?.action || 'updated', item: savedItem, lastSynced, animeList: updatedList };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'FITPULSE_SYNC_EPISODE') {
    sendEpisodeToFitPulse(message.payload)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Ошибка сети' }));
    return true;
  }

  if (message.type === 'FITPULSE_GET_ANIME_LIST') {
    fetchFitPulseAnimeList()
      .then((animeList) => sendResponse({ ok: true, animeList }))
      .catch((err) => sendResponse({ ok: false, error: String(err), animeList: [] }));
    return true;
  }

  if (message.type === 'FITPULSE_SAVE_BINDING') {
    savePageBinding(message.pageKey, message.itemId)
      .then((pageBindings) => sendResponse({ ok: true, pageBindings }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'FITPULSE_RESOLVE_SHIKIMORI') {
    resolveShikimoriAnime(message.shikimoriId)
      .then((info) => sendResponse({ ok: Boolean(info), info }))
      .catch(() => sendResponse({ ok: false, info: null }));
    return true;
  }

  if (message.type === 'FITPULSE_GET_UPDATES') {
    fetchAnimeUpdates(Boolean(message.force))
      .then((updates) => sendResponse({ ok: true, updates }))
      .catch((err) => sendResponse({ ok: false, updates: [], error: String(err) }));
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
