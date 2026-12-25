const DEFAULT_SERVER = 'https://fitness-bot-9f8m.onrender.com';

function normTitleKey(str) {
  return (str || '').toLowerCase().normalize('NFKC').replace(/[^a-zа-яё0-9]/gi, '');
}

async function getConfig() {
  const data = await chrome.storage.local.get({
    serverUrl: DEFAULT_SERVER,
    apiToken: '',
    autoSync: true,
    syncedKeys: {},
    pageBindings: {},
    startedEpisodes: {},
    dismissedSequels: {},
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
    startedEpisodes: data.startedEpisodes && typeof data.startedEpisodes === 'object' ? data.startedEpisodes : {},
    dismissedSequels: data.dismissedSequels && typeof data.dismissedSequels === 'object' ? data.dismissedSequels : {},
    cachedAnimeList: Array.isArray(data.cachedAnimeList) ? data.cachedAnimeList : [],
    cachedAnimeUpdates: Array.isArray(data.cachedAnimeUpdates) ? data.cachedAnimeUpdates : [],
    lastSynced: data.lastSynced || null,
  };
}

async function dismissSequel(shikimoriId) {
  const shikiNum = Number(shikimoriId);
  const cfg = await getConfig();
  if (!Number.isFinite(shikiNum) || shikiNum <= 0) return cfg.dismissedSequels;
  const next = { ...cfg.dismissedSequels, [`shiki:${shikiNum}`]: true };
  await chrome.storage.local.set({ dismissedSequels: next });
  return next;
}

async function markEpisodeStarted({ shikimoriId, title, episode }) {
  const ep = Number(episode);
  if (!Number.isFinite(ep) || ep < 1 || ep > 2000) {
    const cfg = await getConfig();
    return cfg.startedEpisodes;
  }
  const cfg = await getConfig();
  const next = { ...cfg.startedEpisodes };
  let changed = false;

  const shikiNum = Number(shikimoriId);
  if (Number.isFinite(shikiNum) && shikiNum > 0) {
    const k = `shiki:${shikiNum}`;
    if (ep > Number(next[k] || 0)) {
      next[k] = ep;
      changed = true;
    }
  }
  const tKey = normTitleKey(title);
  if (tKey.length >= 2) {
    const k = `title:${tKey}`;
    if (ep > Number(next[k] || 0)) {
      next[k] = ep;
      changed = true;
    }
  }

  if (changed) {
    await chrome.storage.local.set({ startedEpisodes: next });
  }
  return next;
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
    if (res.status === 401) {
      return { animeList: cfg.cachedAnimeList, authError: '🔒 Нужен ключ доступа (HEALTH_IMPORT_TOKEN) в настройках расширения.' };
    }
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok || !Array.isArray(json?.items)) {
      return { animeList: cfg.cachedAnimeList, authError: null };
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
    return { animeList, authError: null };
  } catch {
    return { animeList: cfg.cachedAnimeList, authError: null };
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

  // Update cached anime progress and startedEpisodes right away
  let updatedList = cfg.cachedAnimeList;
  const savedEp = Number(savedItem?.progress ?? payload.episode ?? 0);
  const nextStarted = { ...cfg.startedEpisodes };
  const shikiNum = Number(savedItem?.shikimori_id || payload.shikimoriId || 0);
  if (shikiNum > 0 && savedEp > Number(nextStarted[`shiki:${shikiNum}`] || 0)) {
    nextStarted[`shiki:${shikiNum}`] = savedEp;
  }
  const savedTitleKey = normTitleKey(savedItem?.title || payload.title);
  if (savedTitleKey.length >= 2 && savedEp > Number(nextStarted[`title:${savedTitleKey}`] || 0)) {
    nextStarted[`title:${savedTitleKey}`] = savedEp;
  }

  if (savedItem?.id) {
    const exists = updatedList.some((a) => a.id === savedItem.id);
    if (exists) {
      updatedList = updatedList.map((a) =>
        a.id === savedItem.id
          ? {
              ...a,
              shikimori_id: savedItem.shikimori_id || a.shikimori_id || (shikiNum || null),
              progress: Number(savedItem.progress || 0),
              total: savedItem.total ?? a.total,
              status: savedItem.status,
            }
          : a
      );
    } else {
      updatedList = [
        {
          id: savedItem.id,
          shikimori_id: savedItem.shikimori_id || (shikiNum || null),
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

  // Also immediately prune/update cachedAnimeUpdates so homepage strip reflects the watched episode with 0ms lag
  const nextCachedUpdates = (cfg.cachedAnimeUpdates || [])
    .map((u) => {
      const same =
        (shikiNum > 0 && Number(u.shikimori_id) === shikiNum) ||
        (savedItem?.id && u.id === savedItem.id) ||
        (savedTitleKey.length >= 2 && normTitleKey(u.title) === savedTitleKey);
      if (!same) return u;
      const newWatched = Math.max(Number(u.watched || 0), savedEp);
      const aired = Number(u.aired || 0);
      if (aired <= newWatched) return null;
      return {
        ...u,
        watched: newWatched,
        next_episode: newWatched + 1,
        unwatched_count: aired - newWatched,
        play_url: `https://yanima.space/play/${u.shikimori_id}?episode=${newWatched + 1}`,
      };
    })
    .filter(Boolean);

  await chrome.storage.local.set({
    syncedKeys: Object.fromEntries(entries),
    lastSynced,
    cachedAnimeList: updatedList,
    startedEpisodes: nextStarted,
    cachedAnimeUpdates: nextCachedUpdates,
  });

  return {
    ok: true,
    action: json?.action || 'updated',
    item: savedItem,
    lastSynced,
    animeList: updatedList,
    startedEpisodes: nextStarted,
    updates: nextCachedUpdates,
  };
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
      .then((result) => sendResponse({ ok: !result.authError, animeList: result.animeList, authError: result.authError }))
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

  if (message.type === 'FITPULSE_MARK_STARTED') {
    markEpisodeStarted({
      shikimoriId: message.shikimoriId,
      title: message.title,
      episode: message.episode,
    })
      .then((startedEpisodes) => sendResponse({ ok: true, startedEpisodes }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'FITPULSE_DISMISS_SEQUEL') {
    dismissSequel(message.shikimoriId)
      .then((dismissedSequels) => sendResponse({ ok: true, dismissedSequels }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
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
