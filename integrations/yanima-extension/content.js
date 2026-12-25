(() => {
  // Never run inside embedded iframes (e.g. player iframe)
  if (window.top !== window.self) return;

  const AUTO_SYNC_DELAY_MS = 8 * 60_000; // 8 min watching current episode -> fallback auto-save for last episode of session
  const MIN_WATCH_BEFORE_LEAVE_MS = 5 * 60_000; // Leaving player back to home after >=5 min also counts last episode watched
  const MIN_WATCH_BEFORE_SWITCH_MS = 15_000; // Must stay >=15s on episode N before switching to N+1 counts N as watched
  const IGNORED_TITLES = new Set(['yanima', 'yanima player', 'player', 'плеер', 'главная', 'каталог', 'расписание']);

  let animeList = [];
  let pageBindings = {};
  let startedEpisodes = {};
  let dismissedSequels = {};
  let currentDetected = null;
  let resolvedShikiInfo = null;
  let selectedItemId = ''; // '' = unmatched (or new anime via verified Shikimori ID)
  let manualEpisode = null;
  let autoTimer = null;
  let activeSession = null; // { pageKey, shikimoriId, itemId, title, total, coverImage, episode, startedAt }
  let pillEl = null;
  let toastTimer = null;
  let dismissedNewKeys = new Set();
  let homeStripEl = null;
  let lastHomeStripSig = '';
  let animeUpdates = [];
  let isSyncing = false;
  let statusText = '';

  function norm(str) {
    return (str || '').toLowerCase().normalize('NFKC').replace(/[^a-zа-яё0-9]/gi, '');
  }

  function cleanTitle(raw) {
    if (!raw) return '';
    const cleaned = raw
      .replace(/\s*[—–|-]\s*Yanima.*$/i, '')
      .replace(/\s*смотреть\s+онлайн.*$/i, '')
      .replace(/\s*\d+\s*сери[яию].*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || IGNORED_TITLES.has(cleaned.toLowerCase()) || /^yanima\b/i.test(cleaned)) {
      return '';
    }
    return cleaned;
  }

  function getPageKey() {
    // Stable key per anime page (strip query/hash so episode changes keep the same binding)
    return window.location.pathname.replace(/\/episode[-/]\d+.*$/i, '').replace(/\/+$/, '') || '/';
  }

  function parseEpisodeNumber(text) {
    if (!text) return null;
    const m =
      text.match(/(?:сери[яию]|episode|ep\.?|эпизод)\s*[:#№]?\s*(\d{1,4})/i) ||
      text.match(/(\d{1,4})\s*(?:сери[яию]|эпизод|эп\.?)/i);
    if (m) {
      const n = parseInt(m[1], 10);
      return Number.isFinite(n) && n >= 1 && n <= 2000 ? n : null;
    }
    return null;
  }

  function extractRealTitle() {
    // Try all visible headings & breadcrumbs, skipping "Yanima player"
    const selectors = [
      'main h1',
      'article h1',
      'h1',
      '[class*="anime"][class*="title"]',
      '[class*="Anime"][class*="Title"]',
      'main h2',
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        const t = cleanTitle(node.textContent);
        if (t.length >= 2) return t;
      }
    }
    const ogTitle = cleanTitle(
      document.querySelector('meta[property="og:title"]')?.getAttribute('content')
    );
    if (ogTitle.length >= 2) return ogTitle;

    return cleanTitle(document.title);
  }

  function detectFromPage() {
    const path = window.location.pathname || '/';
    if (
      path === '/' ||
      /^\/(settings|profile|schedule|news|auth|login|register|subscription|catalog|search)/i.test(path)
    ) {
      return null;
    }

    // Yanima URLs like /play/269?episode=347 or /anime/269 contain the official Shikimori ID!
    const shikiMatch = path.match(/^\/(?:play|anime|watch)\/(\d{1,7})\b/i);
    const shikimoriId = shikiMatch ? parseInt(shikiMatch[1], 10) : null;

    const title = extractRealTitle();
    const ogImg = document.querySelector('meta[property="og:image"]')?.getAttribute('content');
    const coverImage = ogImg && /^https:\/\//i.test(ogImg) ? ogImg : null;

    // Only accept explicit episode indicators (URL params/path or episode-labeled active element)
    let episode = null;
    const params = new URLSearchParams(window.location.search);
    for (const key of ['episode', 'ep', 'e', 'series', 'num']) {
      const val = params.get(key);
      if (val && /^\d{1,4}$/.test(val)) {
        const n = parseInt(val, 10);
        if (n >= 1 && n <= 2000) {
          episode = n;
          break;
        }
      }
    }

    if (!episode) {
      const urlMatch = window.location.href.match(/(?:episode|ep|series|seriya)[\/=\-_](\d{1,4})/i);
      if (urlMatch) {
        const n = parseInt(urlMatch[1], 10);
        if (n >= 1 && n <= 2000) episode = n;
      }
    }

    if (!episode) {
      const epSelectors = [
        '[class*="episode"][aria-current="true"]',
        '[class*="episode"][data-active="true"]',
        '[class*="episode"].active',
        '[class*="Episode"].active',
        '[class*="series"].active',
      ];
      for (const sel of epSelectors) {
        const node = document.querySelector(sel);
        if (!node) continue;
        const txt = (node.textContent || '').trim();
        const parsed = parseEpisodeNumber(txt) || (/^\d{1,4}$/.test(txt) ? parseInt(txt, 10) : null);
        if (parsed && parsed >= 1 && parsed <= 2000) {
          episode = parsed;
          break;
        }
      }
    }

    if (!episode) {
      episode = parseEpisodeNumber(document.title);
    }

    const slugTokens = norm(decodeURIComponent(path).replace(/\d+/g, ''));
    return {
      pageKey: getPageKey(),
      shikimoriId,
      title,
      slugTokens,
      episode,
      coverImage,
      url: window.location.href,
    };
  }

  function findBestMatch(detected, shikiInfo) {
    if (!detected || !animeList.length) return null;

    // 1. Saved manual binding for this Yanima page URL
    const boundId = pageBindings[detected.pageKey];
    if (boundId) {
      const bound = animeList.find((a) => a.id === boundId);
      if (bound) return bound;
    }

    // 2. Direct Shikimori ID match (100% exact!)
    if (detected.shikimoriId) {
      const byShiki = animeList.find((a) => Number(a.shikimori_id) === Number(detected.shikimoriId));
      if (byShiki) return byShiki;
    }

    // 3. Strict exact match against Shikimori resolved Russian/Original title OR page title
    // Never use loose substring match so "Чёрный клевер 2" never collides with Season 1 "Чёрный клевер".
    const targetNorms = [
      shikiInfo?.title,
      shikiInfo?.original_title,
      detected.title,
    ]
      .map(norm)
      .filter((s) => s.length >= 2);

    for (const item of animeList) {
      if (detected.shikimoriId && item.shikimori_id && Number(item.shikimori_id) !== Number(detected.shikimoriId)) {
        continue;
      }
      const names = [item.title, item.original_title, item.catalog_title]
        .map(norm)
        .filter((s) => s.length >= 2);

      if (targetNorms.length && names.some((n) => targetNorms.includes(n))) {
        return item;
      }
    }

    return null;
  }

  function getSelectedAnime() {
    if (!selectedItemId) return null;
    return animeList.find((a) => a.id === selectedItemId) || null;
  }

  function getActiveEpisode() {
    if (manualEpisode != null) return manualEpisode;
    const matched = getSelectedAnime();
    if (currentDetected?.episode != null && currentDetected.episode >= 1 && currentDetected.episode <= 2000) {
      // Always trust explicit episode from Yanima URL/player even if cached matched.total is stale on ongoings
      return currentDetected.episode;
    }
    if (matched) {
      const next = (matched.progress || 0) + 1;
      return matched.total ? Math.min(matched.total, next) : next;
    }
    return 1;
  }

  function recordStartedEpisode(shikimoriId, title, episode) {
    const ep = Number(episode);
    if (!Number.isFinite(ep) || ep < 1 || ep > 2000) return;

    let changed = false;
    const shikiNum = Number(shikimoriId);
    if (Number.isFinite(shikiNum) && shikiNum > 0) {
      const k = `shiki:${shikiNum}`;
      if (ep > Number(startedEpisodes[k] || 0)) {
        startedEpisodes[k] = ep;
        changed = true;
      }
    }
    const tNorm = norm(title);
    if (tNorm.length >= 2) {
      const k = `title:${tNorm}`;
      if (ep > Number(startedEpisodes[k] || 0)) {
        startedEpisodes[k] = ep;
        changed = true;
      }
    }

    if (changed) {
      lastHomeStripSig = '';
      chrome.runtime.sendMessage(
        {
          type: 'FITPULSE_MARK_STARTED',
          shikimoriId: Number.isFinite(shikiNum) && shikiNum > 0 ? shikiNum : null,
          title: title || '',
          episode: ep,
        },
        (res) => {
          if (!chrome.runtime.lastError && res?.ok && res.startedEpisodes) {
            startedEpisodes = res.startedEpisodes;
          }
        }
      );
    }
  }

  function ensurePill() {
    if (pillEl) return pillEl;
    pillEl = document.createElement('div');
    pillEl.id = 'fitpulse-yanima-pill';
    Object.assign(pillEl.style, {
      position: 'fixed',
      left: '16px',
      bottom: '16px',
      zIndex: '2147483640',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      background: 'rgba(16, 23, 20, 0.92)',
      color: '#e6eee8',
      border: '1px solid rgba(121, 197, 166, 0.4)',
      borderRadius: '14px',
      padding: '7px 11px',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      fontSize: '12px',
      boxShadow: '0 8px 22px rgba(0,0,0,0.45)',
      backdropFilter: 'blur(8px)',
    });
    document.body.appendChild(pillEl);
    return pillEl;
  }

  function removePill() {
    if (pillEl) {
      pillEl.remove();
      pillEl = null;
    }
  }

  function showTransientStatus(text, durationMs = 3500) {
    statusText = text;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    renderPill();
    toastTimer = setTimeout(() => {
      toastTimer = null;
      statusText = '';
      renderPill();
    }, durationMs);
  }

  function syncPayload(payload, isAuto = false, displayEp = payload.episode) {
    if (isSyncing) return;
    isSyncing = true;
    statusText = isAuto ? `Автозачёт ${displayEp} сер.…` : 'Добавляем…';
    renderPill();

    chrome.runtime.sendMessage({ type: 'FITPULSE_SYNC_EPISODE', payload }, (res) => {
      isSyncing = false;
      if (chrome.runtime.lastError || !res?.ok) {
        showTransientStatus(res?.error || '⚠ Ошибка связи с FitPulse', 4500);
      } else {
        if (Array.isArray(res.animeList)) animeList = res.animeList;
        if (res.startedEpisodes && typeof res.startedEpisodes === 'object') {
          startedEpisodes = res.startedEpisodes;
        }
        if (Array.isArray(res.updates)) {
          animeUpdates = res.updates;
          lastHomeStripSig = '';
        }
        if (res.item?.id && (!currentDetected || !selectedItemId || payload.shikimoriId === currentDetected.shikimoriId)) {
          selectedItemId = res.item.id;
        }
        manualEpisode = null;
        showTransientStatus(
          isAuto
            ? `✓ Засчитана ${displayEp} сер.`
            : `✓ ${res.item?.title || payload.title} (${res.item?.progress ?? displayEp} сер.)`,
          3500
        );
        // Refresh home updates cache in background so homepage strip stays in sync
        chrome.runtime.sendMessage({ type: 'FITPULSE_GET_UPDATES', force: true }, (uRes) => {
          if (!chrome.runtime.lastError && uRes?.ok && Array.isArray(uRes.updates)) {
            animeUpdates = uRes.updates;
            lastHomeStripSig = '';
            renderHomeContinueStrip();
          }
        });
      }
    });
  }

  function syncNow(isAuto = false) {
    if (!currentDetected || isSyncing) return;
    const matched = getSelectedAnime();
    const ep = getActiveEpisode();
    const hasVerifiedShiki = Boolean(currentDetected.shikimoriId);
    const resolvedTitle = matched?.title || resolvedShikiInfo?.title || currentDetected.title;

    // Never auto-create a brand new anime from unknown page titles unless we have a real Shikimori ID!
    if (!matched && !hasVerifiedShiki && (isAuto || !resolvedTitle)) {
      statusText = 'Выбери аниме из списка';
      renderPill();
      return;
    }

    const payload = {
      itemId: matched?.id || null,
      shikimoriId: currentDetected.shikimoriId || null,
      title: resolvedTitle || '',
      episode: ep,
      total: matched?.total || resolvedShikiInfo?.total || null,
      coverImage: resolvedShikiInfo?.image || currentDetected.coverImage,
      createIfMissing: !matched && (hasVerifiedShiki || !isAuto),
      force: !isAuto,
      forceNew: !matched && !isAuto,
    };

    syncPayload(payload, isAuto, ep);
  }

  function maybeAutoCompletePreviousEpisode(prevSession, nextDetected) {
    if (!prevSession || !nextDetected) return;
    if (prevSession.episode == null || nextDetected.episode == null) return;
    // Must be the same anime and advancing to a higher episode (e.g. 5 -> 6)
    const sameAnime =
      (prevSession.shikimoriId && prevSession.shikimoriId === nextDetected.shikimoriId) ||
      prevSession.pageKey === nextDetected.pageKey;
    if (!sameAnime) return;
    if (nextDetected.episode <= prevSession.episode) return;

    const watchedMs = Date.now() - prevSession.startedAt;
    if (watchedMs < MIN_WATCH_BEFORE_SWITCH_MS) return;

    const matched =
      (prevSession.itemId && animeList.find((a) => a.id === prevSession.itemId)) || null;
    if (!matched && !prevSession.shikimoriId) return;
    if (matched && matched.progress >= prevSession.episode) return;

    const finishedEp = prevSession.episode;
    const key = `${(matched?.id || `shiki-${prevSession.shikimoriId}`).toString().toLowerCase()}::${finishedEp}`;

    chrome.runtime.sendMessage({ type: 'FITPULSE_GET_STATE' }, (state) => {
      if (chrome.runtime.lastError || !state?.ok || !state.autoSync) return;
      if (state.syncedKeys && state.syncedKeys[key]) return;

      syncPayload(
        {
          itemId: matched?.id || null,
          shikimoriId: prevSession.shikimoriId || null,
          title: matched?.title || prevSession.title || '',
          episode: finishedEp,
          total: matched?.total || prevSession.total || null,
          coverImage: prevSession.coverImage || null,
          createIfMissing: !matched && Boolean(prevSession.shikimoriId),
          force: false,
          forceNew: false,
        },
        true,
        finishedEp
      );
    });
  }

  function scheduleAutoSync() {
    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimer = null;
    }
    const matched = getSelectedAnime();
    const hasVerifiedShiki = Boolean(currentDetected?.shikimoriId);
    // Auto-sync when matched to an existing FitPulse anime OR verified Shikimori ID, with explicit episode
    if (!currentDetected || (!matched && !hasVerifiedShiki) || currentDetected.episode == null) return;

    const ep = getActiveEpisode();
    if (matched && matched.progress >= ep) return;

    const key = `${(matched?.id || `shiki-${currentDetected.shikimoriId}`).toString().toLowerCase()}::${ep}`;
    chrome.runtime.sendMessage({ type: 'FITPULSE_GET_STATE' }, (state) => {
      if (chrome.runtime.lastError || !state?.ok) return;
      if (!state.autoSync) return;
      if (state.syncedKeys && state.syncedKeys[key]) return;
      autoTimer = setTimeout(() => syncNow(true), AUTO_SYNC_DELAY_MS);
    });
  }

  function renderPill() {
    if (!currentDetected) {
      removePill();
      return;
    }

    const matched = getSelectedAnime();
    const hasToast = Boolean(statusText);
    const showAddNewChip =
      !matched &&
      !isSyncing &&
      !dismissedNewKeys.has(currentDetected.pageKey) &&
      Boolean(resolvedShikiInfo?.title || currentDetected.title || currentDetected.shikimoriId);

    // Stay completely invisible on tracked anime unless showing a brief auto-sync toast!
    if (!hasToast && !showAddNewChip) {
      removePill();
      return;
    }

    const el = ensurePill();
    el.innerHTML = '';

    const badge = document.createElement('span');
    badge.textContent = '⚡';
    badge.style.color = '#79c5a6';

    if (hasToast) {
      const msg = document.createElement('span');
      msg.textContent = statusText;
      msg.style.color = statusText.startsWith('⚠') ? '#f3b0b8' : '#d8efe3';
      msg.style.fontWeight = '600';
      el.append(badge, msg);
      return;
    }

    // Minimal one-click button ONLY for brand-new anime not yet in FitPulse
    const newTitle = resolvedShikiInfo?.title || currentDetected.title || `#${currentDetected.shikimoriId}`;
    const shortTitle = newTitle.length > 26 ? `${newTitle.slice(0, 25)}…` : newTitle;

    const addBtn = document.createElement('button');
    addBtn.textContent = `+ В FitPulse: ${shortTitle}`;
    Object.assign(addBtn.style, {
      background: '#79c5a6',
      color: '#10261b',
      border: 'none',
      borderRadius: '9px',
      padding: '5px 10px',
      fontSize: '12px',
      fontWeight: '700',
      cursor: 'pointer',
      whiteSpace: 'nowrap',
    });
    addBtn.onclick = () => syncNow(false);

    const closeBtn = document.createElement('button');
    closeBtn.textContent = '×';
    closeBtn.title = 'Скрыть';
    Object.assign(closeBtn.style, {
      background: 'transparent',
      color: '#91a797',
      border: 'none',
      fontSize: '16px',
      lineHeight: '1',
      cursor: 'pointer',
      padding: '0 2px',
    });
    closeBtn.onclick = () => {
      dismissedNewKeys.add(currentDetected.pageKey);
      renderPill();
    };

    el.append(badge, addBtn, closeBtn);
  }

  function maybeAutoCompleteLeavingSession(prevSession) {
    if (!prevSession || prevSession.episode == null) return;
    const watchedMs = Date.now() - prevSession.startedAt;
    if (watchedMs < MIN_WATCH_BEFORE_LEAVE_MS) return;

    const matched =
      (prevSession.itemId && animeList.find((a) => a.id === prevSession.itemId)) || null;
    if (!matched && !prevSession.shikimoriId) return;
    if (matched && matched.progress >= prevSession.episode) return;

    const finishedEp = prevSession.episode;
    const key = `${(matched?.id || `shiki-${prevSession.shikimoriId}`).toString().toLowerCase()}::${finishedEp}`;

    chrome.runtime.sendMessage({ type: 'FITPULSE_GET_STATE' }, (state) => {
      if (chrome.runtime.lastError || !state?.ok || !state.autoSync) return;
      if (state.syncedKeys && state.syncedKeys[key]) return;

      syncPayload(
        {
          itemId: matched?.id || null,
          shikimoriId: prevSession.shikimoriId || null,
          title: matched?.title || prevSession.title || '',
          episode: finishedEp,
          total: matched?.total || prevSession.total || null,
          coverImage: prevSession.coverImage || null,
          createIfMissing: !matched && Boolean(prevSession.shikimoriId),
          force: false,
          forceNew: false,
        },
        true,
        finishedEp
      );
    });
  }

  function removeHomeStrip() {
    const existing = document.getElementById('fitpulse-continue-strip');
    if (existing) existing.remove();
    homeStripEl = null;
    lastHomeStripSig = '';
  }

  function findContinueWatchingAnchor() {
    const headings = document.querySelectorAll('h1, h2, h3, h4, div, span');
    for (const el of headings) {
      if (el.children.length > 1) continue;
      const txt = (el.textContent || '').trim();
      if (/^продолжить просмотр$/i.test(txt)) {
        const container = el.closest('section') || el.parentElement || el;
        return { container, headingEl: el };
      }
    }
    return null;
  }

  function readYanimaContinueWatchingMap(anchor) {
    const byShiki = new Map();
    const byTitle = new Map();
    if (!anchor) return { byShiki, byTitle };

    const record = (shikiId, rawTitle, ep) => {
      if (!Number.isFinite(ep) || ep < 1 || ep > 2000) return;
      if (Number.isFinite(shikiId) && shikiId > 0) {
        byShiki.set(shikiId, Math.max(byShiki.get(shikiId) || 0, ep));
      }
      if (rawTitle) {
        const isEllipsis = /(?:\.\.\.|…)\s*$/.test(rawTitle);
        const cleaned = norm(rawTitle.replace(/(?:\.\.\.|…)+\s*$/, ''));
        if (cleaned.length >= 2) {
          const prev = byTitle.get(cleaned);
          byTitle.set(cleaned, {
            ep: Math.max(prev?.ep || 0, ep),
            prefixOnly: Boolean(isEllipsis && prev?.prefixOnly !== false),
          });
        }
      }
    };

    const scanRoot = (root) => {
      if (!root || root.id === 'fitpulse-continue-strip') return;

      // 1. Inspect links and interactive cards inside Yanima's own "Продолжить просмотр" row
      const candidates = root.querySelectorAll('a[href*="/play/"], a[href*="/anime/"], [role="button"], article, li');
      const seenNodes = new Set();
      for (const node of candidates) {
        if (seenNodes.has(node) || node.closest?.('#fitpulse-continue-strip')) continue;
        seenNodes.add(node);
        const text = (node.innerText || node.textContent || '').trim();
        const href = node.getAttribute?.('href') || '';
        const shikiMatch = href.match(/\/(?:play|anime|watch)\/(\d{1,7})\b/i);
        const shikiId = shikiMatch ? parseInt(shikiMatch[1], 10) : null;

        let ep = null;
        const hrefEp = href.match(/[?&](?:episode|ep)=(\d{1,4})\b/i);
        if (hrefEp) ep = parseInt(hrefEp[1], 10);
        if (!ep) ep = parseEpisodeNumber(text);
        if (!ep) continue;

        const lines = text
          .split(/\n+/)
          .map((s) => s.trim())
          .filter((s) => s && !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(s) && !/^[^\d\n]{0,4}\d{1,4}\s*(?:эпизод|сери|эп\.?)/i.test(s));
        const cardTitle = lines[0] || '';
        record(shikiId, cardTitle, ep);
      }

      // 2. Fallback: plain <div> cards without <a>/role="button"
      if (byShiki.size === 0 && byTitle.size === 0) {
        const spans = root.querySelectorAll('div, span, p');
        for (const el of spans) {
          if (el.children.length > 1 || el.closest?.('#fitpulse-continue-strip')) continue;
          const txt = (el.textContent || '').trim();
          if (!/^[^\d\n]{0,4}\d{1,4}\s*(?:эпизод|сери[яию]|эп\.?)$/i.test(txt)) continue;
          const ep = parseEpisodeNumber(txt);
          if (!ep) continue;
          let card = el.parentElement;
          for (let depth = 0; depth < 5 && card && card !== root; depth++) {
            const cardText = (card.innerText || '').trim();
            const lines = cardText
              .split(/\n+/)
              .map((s) => s.trim())
              .filter((s) => s && !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(s) && !/^[^\d\n]{0,4}\d{1,4}\s*(?:эпизод|сери|эп\.?)/i.test(s));
            if (lines.length >= 1 && lines.length <= 3 && !/^продолжить просмотр$/i.test(lines[0])) {
              record(null, lines[0], ep);
              break;
            }
            card = card.parentElement;
          }
        }
      }
    };

    scanRoot(anchor);
    if (byShiki.size === 0 && byTitle.size === 0 && anchor.nextElementSibling) {
      scanRoot(anchor.nextElementSibling);
    }

    return { byShiki, byTitle };
  }

  function lookupYanimaContinueEpisode(domMap, shikimoriId, titleNorm) {
    if (!domMap) return 0;
    let best = 0;
    if (shikimoriId && domMap.byShiki.has(Number(shikimoriId))) {
      best = Math.max(best, domMap.byShiki.get(Number(shikimoriId)) || 0);
    }
    if (titleNorm) {
      const exact = domMap.byTitle.get(titleNorm);
      if (exact) best = Math.max(best, exact.ep);
      for (const [k, info] of domMap.byTitle.entries()) {
        if (info.prefixOnly && k.length >= 8 && titleNorm.startsWith(k)) {
          best = Math.max(best, info.ep);
        }
      }
    }
    return best;
  }

  function renderHomeContinueStrip() {
    const path = window.location.pathname || '/';
    if (path !== '/' && !/^\/home\/?$/i.test(path)) {
      removeHomeStrip();
      return;
    }

    const found = findContinueWatchingAnchor();
    if (!found || !found.container.parentElement) return;
    const { container: anchor, headingEl } = found;

    // Combine FitPulse watched progress + locally started episodes + Yanima's own "Продолжить просмотр" cards
    const yanimaDomMap = readYanimaContinueWatchingMap(anchor);
    const unstartedItems = [];

    for (const u of animeUpdates) {
      if (!u || (!u.is_ongoing && !u.is_new_season)) continue;
      const aired = Number(u.aired || 0);
      if (aired <= 0) continue;

      const shikiId = Number(u.shikimori_id || 0);
      if (u.is_new_season && shikiId > 0 && dismissedSequels[`shiki:${shikiId}`]) {
        continue;
      }
      const titleNorm = norm(u.title);
      const listMatch = animeList.find(
        (a) =>
          (shikiId > 0 && Number(a.shikimori_id) === shikiId) ||
          a.id === u.id ||
          (titleNorm.length >= 2 && norm(a.title) === titleNorm)
      );

      const fromFitPulse = Math.max(Number(u.watched || 0), Number(listMatch?.progress || 0));
      const fromStarted = Math.max(
        shikiId > 0 ? Number(startedEpisodes[`shiki:${shikiId}`] || 0) : 0,
        titleNorm.length >= 2 ? Number(startedEpisodes[`title:${titleNorm}`] || 0) : 0
      );
      const fromYanimaDom = lookupYanimaContinueEpisode(yanimaDomMap, shikiId, titleNorm);

      // Show ONLY episodes that the user has NOT started watching yet!
      const effectiveStarted = Math.max(fromFitPulse, fromStarted, fromYanimaDom);
      const unstartedCount = aired - effectiveStarted;
      if (unstartedCount <= 0) continue;

      const nextEp = effectiveStarted + 1;
      unstartedItems.push({
        ...u,
        watched: effectiveStarted,
        next_episode: nextEp,
        unwatched_count: unstartedCount,
        play_url: shikiId > 0 ? `https://yanima.space/play/${shikiId}?episode=${nextEp}` : u.play_url,
      });
    }

    if (!unstartedItems.length) {
      removeHomeStrip();
      return;
    }

    // Match the exact horizontal inset of Yanima's own "Продолжить просмотр" heading
    const parentRect = anchor.parentElement.getBoundingClientRect();
    const headingRect = headingEl.getBoundingClientRect();
    const computedSidePad = Math.max(24, Math.min(72, Math.round(headingRect.left - parentRect.left)));

    const sig =
      unstartedItems
        .map((it) => `${it.id}:${it.next_episode}:${it.unwatched_count}:${it.aired}`)
        .join('|') + `@${computedSidePad}`;
    if (sig === lastHomeStripSig && document.getElementById('fitpulse-continue-strip')) {
      return;
    }
    lastHomeStripSig = sig;

    let strip = document.getElementById('fitpulse-continue-strip');
    if (!strip) {
      strip = document.createElement('section');
      strip.id = 'fitpulse-continue-strip';
      anchor.insertAdjacentElement('beforebegin', strip);
    }
    Object.assign(strip.style, {
      position: 'relative',
      zIndex: '10',
      margin: '16px 0 28px 0',
      padding: `0 ${computedSidePad}px`,
      boxSizing: 'border-box',
      width: '100%',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    });
    homeStripEl = strip;
    strip.innerHTML = '';

    const header = document.createElement('div');
    Object.assign(header.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: '14px',
      gap: '12px',
    });

    const titleWrap = document.createElement('div');
    Object.assign(titleWrap.style, { display: 'flex', alignItems: 'center', gap: '10px' });

    const heading = document.createElement('h2');
    heading.textContent = 'Вышли новые серии';
    Object.assign(heading.style, {
      margin: '0',
      fontSize: '21px',
      fontWeight: '700',
      color: '#ffffff',
      letterSpacing: '-0.2px',
    });

    const tag = document.createElement('span');
    tag.textContent = '⚡ FitPulse';
    Object.assign(tag.style, {
      fontSize: '12px',
      fontWeight: '700',
      color: '#79c5a6',
      background: 'rgba(36, 59, 45, 0.9)',
      border: '1px solid rgba(121, 197, 166, 0.45)',
      borderRadius: '999px',
      padding: '3px 10px',
    });
    titleWrap.append(heading, tag);

    const refreshBtn = document.createElement('button');
    refreshBtn.textContent = '↻ Обновить';
    Object.assign(refreshBtn.style, {
      background: 'rgba(255,255,255,0.06)',
      border: '1px solid rgba(255,255,255,0.18)',
      color: '#dce6df',
      borderRadius: '10px',
      padding: '6px 12px',
      fontSize: '12px',
      fontWeight: '600',
      cursor: 'pointer',
      flexShrink: '0',
    });
    refreshBtn.onclick = () => {
      refreshBtn.textContent = 'Обновляем…';
      lastHomeStripSig = '';
      chrome.runtime.sendMessage({ type: 'FITPULSE_GET_UPDATES', force: true }, (res) => {
        if (!chrome.runtime.lastError && res?.ok && Array.isArray(res.updates)) {
          animeUpdates = res.updates;
          renderHomeContinueStrip();
        } else {
          refreshBtn.textContent = '↻ Обновить';
        }
      });
    };
    header.append(titleWrap, refreshBtn);

    const row = document.createElement('div');
    Object.assign(row.style, {
      display: 'flex',
      gap: '14px',
      overflowX: 'auto',
      paddingBottom: '6px',
    });

    for (const item of unstartedItems) {
      const isNewSeason = Boolean(item.is_new_season);
      const card = document.createElement('a');
      card.href = item.play_url;
      card.addEventListener('click', () => {
        // Immediately mark this episode as started so it disappears from "Вышли новые серии"
        recordStartedEpisode(item.shikimori_id, item.title, item.next_episode);
      });
      Object.assign(card.style, {
        position: 'relative',
        flex: '0 0 282px',
        height: '156px',
        borderRadius: '16px',
        overflow: 'hidden',
        textDecoration: 'none',
        background: '#19221f',
        border: isNewSeason
          ? '1px solid rgba(234, 198, 118, 0.7)'
          : '1px solid rgba(121, 197, 166, 0.45)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '14px 16px',
        boxSizing: 'border-box',
        transition: 'transform 0.15s ease',
      });
      card.onmouseenter = () => { card.style.transform = 'translateY(-2px)'; };
      card.onmouseleave = () => { card.style.transform = 'translateY(0)'; };

      if (item.cover_image) {
        const bg = document.createElement('img');
        bg.src = item.cover_image;
        bg.alt = '';
        Object.assign(bg.style, {
          position: 'absolute',
          inset: '0',
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          opacity: '0.54',
          pointerEvents: 'none',
        });
        card.appendChild(bg);
      }

      const scrim = document.createElement('div');
      Object.assign(scrim.style, {
        position: 'absolute',
        inset: '0',
        background: 'linear-gradient(180deg, rgba(12,16,14,0.76) 0%, rgba(12,16,14,0.28) 45%, rgba(12,16,14,0.95) 100%)',
        pointerEvents: 'none',
      });
      card.appendChild(scrim);

      const topRow = document.createElement('div');
      Object.assign(topRow.style, {
        position: 'relative',
        zIndex: '1',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        gap: '8px',
      });

      const titleCol = document.createElement('div');
      Object.assign(titleCol.style, { flex: '1', minWidth: '0' });

      const titleEl = document.createElement('div');
      titleEl.textContent = item.title;
      Object.assign(titleEl.style, {
        fontSize: '15px',
        fontWeight: '700',
        color: '#ffffff',
        lineHeight: '1.25',
        overflow: 'hidden',
        display: '-webkit-box',
        WebkitLineClamp: '2',
        WebkitBoxOrient: 'vertical',
      });
      titleCol.appendChild(titleEl);

      if (isNewSeason && item.parent_title) {
        const parentEl = document.createElement('div');
        parentEl.textContent = `После «${item.parent_title}»`;
        Object.assign(parentEl.style, {
          fontSize: '11px',
          color: '#d9ccb0',
          marginTop: '3px',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        });
        titleCol.appendChild(parentEl);
      }

      const badgesWrap = document.createElement('div');
      Object.assign(badgesWrap.style, {
        display: 'flex',
        alignItems: 'center',
        gap: '5px',
        flexShrink: '0',
      });

      const newPill = document.createElement('span');
      newPill.textContent = isNewSeason
        ? (item.unwatched_count > 1 ? `Новый сезон · +${item.unwatched_count}` : 'Новый сезон')
        : `+${item.unwatched_count}`;
      Object.assign(newPill.style, {
        flexShrink: '0',
        background: isNewSeason ? '#eac676' : '#79c5a6',
        color: isNewSeason ? '#241a06' : '#10261b',
        fontSize: '11px',
        fontWeight: '800',
        borderRadius: '9px',
        padding: '3px 8px',
        whiteSpace: 'nowrap',
      });
      badgesWrap.appendChild(newPill);

      if (isNewSeason && item.shikimori_id) {
        const dismissBtn = document.createElement('button');
        dismissBtn.textContent = '×';
        dismissBtn.title = 'Скрыть этот сезон';
        Object.assign(dismissBtn.style, {
          background: 'rgba(12, 16, 14, 0.72)',
          color: '#cfd9d2',
          border: '1px solid rgba(255,255,255,0.22)',
          borderRadius: '999px',
          width: '22px',
          height: '22px',
          fontSize: '14px',
          lineHeight: '1',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '0',
        });
        dismissBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const key = `shiki:${item.shikimori_id}`;
          dismissedSequels[key] = true;
          lastHomeStripSig = '';
          chrome.runtime.sendMessage({ type: 'FITPULSE_DISMISS_SEQUEL', shikimoriId: item.shikimori_id });
          renderHomeContinueStrip();
        });
        badgesWrap.appendChild(dismissBtn);
      }

      topRow.append(titleCol, badgesWrap);

      const bottomRow = document.createElement('div');
      Object.assign(bottomRow.style, {
        position: 'relative',
        zIndex: '1',
        display: 'flex',
        flexDirection: 'column',
        gap: '7px',
      });

      const epLine = document.createElement('div');
      if (isNewSeason) {
        epLine.textContent =
          item.unwatched_count === 1
            ? `▶ ${item.next_episode} эпизод · новый сезон`
            : `▶ ${item.next_episode} эпизод · вышло ${item.aired} сер.`;
      } else {
        epLine.textContent =
          item.unwatched_count === 1
            ? `▶ ${item.next_episode} эпизод · новая серия`
            : `▶ ${item.next_episode} эпизод · новые ${item.next_episode}–${item.aired}`;
      }
      Object.assign(epLine.style, {
        fontSize: '15px',
        fontWeight: '700',
        color: '#f2f7f3',
      });

      const barTrack = document.createElement('div');
      Object.assign(barTrack.style, {
        height: '4px',
        borderRadius: '4px',
        background: 'rgba(255,255,255,0.22)',
        overflow: 'hidden',
      });
      const barFill = document.createElement('div');
      const pct = item.aired > 0 ? Math.min(100, Math.round((item.watched / item.aired) * 100)) : 0;
      Object.assign(barFill.style, {
        width: `${pct}%`,
        height: '100%',
        background: '#a855f7',
      });
      barTrack.appendChild(barFill);

      bottomRow.append(epLine, barTrack);
      card.append(topRow, bottomRow);
      row.appendChild(card);
    }

    strip.append(header, row);

    // Compensate for any negative margin-top / transform on Yanima's "Продолжить просмотр" section
    requestAnimationFrame(() => {
      const stripEl = document.getElementById('fitpulse-continue-strip');
      if (!stripEl || !anchor.isConnected) return;
      const overlap = stripEl.getBoundingClientRect().bottom - anchor.getBoundingClientRect().top;
      if (overlap > -24) {
        const currentMb = parseFloat(window.getComputedStyle(stripEl).marginBottom) || 28;
        stripEl.style.marginBottom = `${Math.ceil(currentMb + overlap + 28)}px`;
      }
    });
  }

  let lastSignature = '';
  let lastResolvedShikiId = null;

  function tickDetect() {
    renderHomeContinueStrip();
    const next = detectFromPage();
    const sig = next ? `${next.pageKey}::${next.shikimoriId}::${next.title}::${next.episode}` : '';
    if (sig !== lastSignature) {
      const prevSession = activeSession;
      lastSignature = sig;
      currentDetected = next;
      manualEpisode = null;
      statusText = '';
      if (next) {
        if (next.shikimoriId !== lastResolvedShikiId) {
          resolvedShikiInfo = null;
          lastResolvedShikiId = next.shikimoriId;
        }
        const best = findBestMatch(next, resolvedShikiInfo);
        selectedItemId = best ? best.id : '';

        // If user just switched from episode N -> N+1 on the same anime, mark episode N watched immediately!
        maybeAutoCompletePreviousEpisode(prevSession, next);

        // Mark current opened episode as STARTED right away so it disappears from "Вышли новые серии"
        if (next.episode != null) {
          recordStartedEpisode(
            next.shikimoriId,
            best?.title || resolvedShikiInfo?.title || next.title,
            next.episode
          );
        }

        activeSession = {
          pageKey: next.pageKey,
          shikimoriId: next.shikimoriId,
          itemId: selectedItemId || null,
          title: best?.title || resolvedShikiInfo?.title || next.title,
          total: best?.total || resolvedShikiInfo?.total || null,
          coverImage: resolvedShikiInfo?.image || next.coverImage,
          episode: next.episode,
          startedAt: Date.now(),
        };

        renderPill();
        scheduleAutoSync();

        if (next.shikimoriId && !resolvedShikiInfo) {
          const requestedId = next.shikimoriId;
          chrome.runtime.sendMessage(
            { type: 'FITPULSE_RESOLVE_SHIKIMORI', shikimoriId: requestedId },
            (res) => {
              if (chrome.runtime.lastError || !res?.ok || !res.info) return;
              if (currentDetected?.shikimoriId !== requestedId) return;
              resolvedShikiInfo = res.info;
              if (!selectedItemId) {
                const reMatched = findBestMatch(currentDetected, resolvedShikiInfo);
                if (reMatched) selectedItemId = reMatched.id;
              }
              if (currentDetected?.episode != null) {
                recordStartedEpisode(requestedId, resolvedShikiInfo.title, currentDetected.episode);
              }
              if (activeSession && activeSession.shikimoriId === requestedId) {
                activeSession.itemId = selectedItemId || activeSession.itemId;
                activeSession.title = resolvedShikiInfo.title || activeSession.title;
                activeSession.total = resolvedShikiInfo.total || activeSession.total;
                activeSession.coverImage = resolvedShikiInfo.image || activeSession.coverImage;
              }
              renderPill();
              scheduleAutoSync();
            }
          );
        }
      } else {
        maybeAutoCompleteLeavingSession(prevSession);
        activeSession = null;
        resolvedShikiInfo = null;
        lastResolvedShikiId = null;
        selectedItemId = '';
        renderPill();
      }
    }
  }

  function bootstrap() {
    chrome.runtime.sendMessage({ type: 'FITPULSE_GET_STATE' }, (state) => {
      if (!chrome.runtime.lastError && state?.ok) {
        pageBindings = state.pageBindings || {};
        if (state.startedEpisodes && typeof state.startedEpisodes === 'object') {
          startedEpisodes = state.startedEpisodes;
        }
        if (state.dismissedSequels && typeof state.dismissedSequels === 'object') {
          dismissedSequels = state.dismissedSequels;
        }
        if (Array.isArray(state.cachedAnimeList)) animeList = state.cachedAnimeList;
        // Render cached new-episode cards IMMEDIATELY (0ms delay), then refresh silently in background!
        if (Array.isArray(state.cachedAnimeUpdates) && state.cachedAnimeUpdates.length) {
          animeUpdates = state.cachedAnimeUpdates;
          lastHomeStripSig = '';
          renderHomeContinueStrip();
        }
      }
      chrome.runtime.sendMessage({ type: 'FITPULSE_GET_ANIME_LIST' }, (res) => {
        if (!chrome.runtime.lastError && Array.isArray(res?.animeList)) {
          animeList = res.animeList;
          lastHomeStripSig = '';
        }
        if (!chrome.runtime.lastError && res?.authError) {
          showTransientStatus('🔒 Введи ключ доступа в иконке FitPulse', 8000);
        }
        lastSignature = '';
        tickDetect();
      });
      chrome.runtime.sendMessage({ type: 'FITPULSE_GET_UPDATES', force: false }, (res) => {
        if (!chrome.runtime.lastError && res?.ok && Array.isArray(res.updates)) {
          animeUpdates = res.updates;
          lastHomeStripSig = '';
          renderHomeContinueStrip();
        }
      });
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'FITPULSE_PAGE_INFO') {
      const matched = getSelectedAnime();
      sendResponse({
        detected: currentDetected
          ? {
              ...currentDetected,
              itemId: matched?.id || '',
              matchedTitle: matched?.title || '',
              episode: getActiveEpisode(),
              total: matched?.total || null,
            }
          : null,
        animeList,
      });
      return true;
    }
    return false;
  });

  bootstrap();
  // Catch SPA episode switches within 1 second
  window.addEventListener('popstate', tickDetect);
  setInterval(tickDetect, 1000);
})();
