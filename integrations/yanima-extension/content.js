(() => {
  const AUTO_SYNC_DELAY_MS = 180_000; // 3 minutes watching an episode -> auto-save to FitPulse
  let currentDetected = null;
  let manualEpisode = null;
  let autoTimer = null;
  let pillEl = null;
  let isSyncing = false;
  let statusText = '';

  function cleanTitle(raw) {
    if (!raw) return '';
    return raw
      .replace(/\s*[—–|-]\s*Yanima.*$/i, '')
      .replace(/\s*смотреть\s+онлайн.*$/i, '')
      .replace(/\s*\d+\s*сери[яию].*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseEpisodeNumber(text) {
    if (!text) return null;
    const m =
      text.match(/(?:сери[яию]|episode|ep\.?|эпизод)\s*[:#№]?\s*(\d{1,4})/i) ||
      text.match(/(\d{1,4})\s*(?:сери[яию]|эпизод|эп\.?)/i);
    if (m) {
      const n = parseInt(m[1], 10);
      return Number.isFinite(n) && n >= 1 && n <= 5000 ? n : null;
    }
    return null;
  }

  function detectFromPage() {
    // Only show on anime/watch pages, not home/settings/profile
    const path = window.location.pathname || '';
    if (
      path === '/' ||
      /^\/(settings|profile|schedule|news|auth|login|register|subscription)/i.test(path)
    ) {
      return null;
    }

    // 1. Title from H1 or og:title
    const h1 = document.querySelector('h1');
    const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
    const title = cleanTitle(h1?.textContent || ogTitle || document.title);
    if (!title || title.length < 2) return null;

    // 2. Cover from og:image
    const ogImg = document.querySelector('meta[property="og:image"]')?.getAttribute('content');
    const coverImage = ogImg && /^https:\/\//i.test(ogImg) ? ogImg : null;

    // 3. Episode number from URL query/hash/path -> active DOM elements -> page title
    let episode = null;
    const params = new URLSearchParams(window.location.search);
    for (const key of ['episode', 'ep', 'e', 'series', 'num']) {
      const val = params.get(key);
      if (val && /^\d{1,4}$/.test(val)) {
        episode = parseInt(val, 10);
        break;
      }
    }

    if (!episode) {
      const urlMatch = window.location.href.match(/(?:episode|ep|series|seriya)[\/=\-_](\d{1,4})/i);
      if (urlMatch) episode = parseInt(urlMatch[1], 10);
    }

    if (!episode) {
      const activeSelectors = [
        '[aria-current="true"]',
        '[aria-selected="true"]',
        '[data-active="true"]',
        'button.active',
        'a.active',
        '[class*="episode"][class*="active"]',
        '[class*="Episode"][class*="active"]',
        '[class*="series"][class*="active"]',
      ];
      for (const sel of activeSelectors) {
        const nodes = document.querySelectorAll(sel);
        for (const node of nodes) {
          const txt = (node.textContent || '').trim();
          const parsed = parseEpisodeNumber(txt) || (/^\d{1,4}$/.test(txt) ? parseInt(txt, 10) : null);
          if (parsed && parsed >= 1 && parsed <= 5000) {
            episode = parsed;
            break;
          }
        }
        if (episode) break;
      }
    }

    if (!episode) {
      episode = parseEpisodeNumber(document.title);
    }

    // 4. Total episodes from page text (e.g. "12 серий", "5 / 12", "из 12")
    let total = null;
    const bodySnippet = (document.body?.innerText || '').slice(0, 6000);
    const totalMatch =
      bodySnippet.match(/(?:эпизод(?:ы|ов)?|серий?)\s*[:\-]?\s*(?:\d+\s*(?:из|\/)\s*)?(\d{1,4})/i) ||
      bodySnippet.match(/\b\d{1,4}\s*\/\s*(\d{1,4})\s*(?:сер|эп)/i);
    if (totalMatch) {
      const t = parseInt(totalMatch[1], 10);
      if (Number.isFinite(t) && t >= 1 && t <= 5000) total = t;
    }

    return {
      title,
      episode: episode || 1,
      episodeAutoDetected: episode !== null,
      total,
      coverImage,
      url: window.location.href,
    };
  }

  function ensurePill() {
    if (pillEl) return pillEl;
    pillEl = document.createElement('div');
    pillEl.id = 'fitpulse-yanima-pill';
    Object.assign(pillEl.style, {
      position: 'fixed',
      right: '16px',
      bottom: '16px',
      zIndex: '2147483640',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      background: 'rgba(16, 23, 20, 0.94)',
      color: '#e6eee8',
      border: '1px solid #33473b',
      borderRadius: '16px',
      padding: '8px 12px',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      fontSize: '12px',
      boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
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

  function getActiveEpisode() {
    if (manualEpisode != null) return manualEpisode;
    return currentDetected?.episode || 1;
  }

  function syncNow(isAuto = false) {
    if (!currentDetected || isSyncing) return;
    const ep = getActiveEpisode();
    const payload = {
      title: currentDetected.title,
      episode: ep,
      total: currentDetected.total,
      coverImage: currentDetected.coverImage,
    };

    isSyncing = true;
    statusText = isAuto ? 'Автозапись…' : 'Сохраняем…';
    renderPill();

    chrome.runtime.sendMessage(
      { type: 'FITPULSE_SYNC_EPISODE', payload },
      (res) => {
        isSyncing = false;
        if (chrome.runtime.lastError || !res?.ok) {
          statusText = res?.error || 'Ошибка связи';
        } else {
          statusText = `✓ Записано (${ep} сер.)`;
        }
        renderPill();
      }
    );
  }

  function scheduleAutoSync() {
    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimer = null;
    }
    if (!currentDetected || !currentDetected.episodeAutoDetected) return;

    const ep = getActiveEpisode();
    const key = `${currentDetected.title.trim().toLowerCase()}::${ep}`;

    chrome.runtime.sendMessage({ type: 'FITPULSE_GET_STATE' }, (state) => {
      if (chrome.runtime.lastError || !state?.ok) return;
      if (!state.autoSync) return;
      if (state.syncedKeys && state.syncedKeys[key]) {
        statusText = `✓ Уже в FitPulse (${ep} сер.)`;
        renderPill();
        return;
      }
      autoTimer = setTimeout(() => syncNow(true), AUTO_SYNC_DELAY_MS);
    });
  }

  function renderPill() {
    if (!currentDetected) {
      removePill();
      return;
    }
    const el = ensurePill();
    const ep = getActiveEpisode();
    el.innerHTML = '';

    const badge = document.createElement('span');
    badge.textContent = '⚡';
    badge.style.color = '#79c5a6';
    badge.style.fontWeight = '700';

    const label = document.createElement('span');
    label.textContent = statusText || `${currentDetected.title.slice(0, 22)}${currentDetected.title.length > 22 ? '…' : ''}`;
    label.style.maxWidth = '155px';
    label.style.overflow = 'hidden';
    label.style.textOverflow = 'ellipsis';
    label.style.whiteSpace = 'nowrap';
    label.style.color = statusText.startsWith('✓') ? '#79c5a6' : '#e6eee8';

    const minusBtn = document.createElement('button');
    minusBtn.textContent = '−';
    Object.assign(minusBtn.style, miniBtnStyle);
    minusBtn.onclick = () => {
      manualEpisode = Math.max(1, getActiveEpisode() - 1);
      statusText = '';
      renderPill();
    };

    const epText = document.createElement('strong');
    epText.textContent = `${ep} сер.`;
    epText.style.color = '#d7ad76';
    epText.style.minWidth = '42px';
    epText.style.textAlign = 'center';

    const plusBtn = document.createElement('button');
    plusBtn.textContent = '+';
    Object.assign(plusBtn.style, miniBtnStyle);
    plusBtn.onclick = () => {
      manualEpisode = getActiveEpisode() + 1;
      statusText = '';
      renderPill();
    };

    const saveBtn = document.createElement('button');
    saveBtn.textContent = isSyncing ? '…' : 'В FitPulse';
    saveBtn.disabled = isSyncing;
    Object.assign(saveBtn.style, {
      background: '#79c5a6',
      color: '#10261b',
      border: 'none',
      borderRadius: '10px',
      padding: '5px 10px',
      fontSize: '12px',
      fontWeight: '700',
      cursor: 'pointer',
    });
    saveBtn.onclick = () => syncNow(false);

    el.append(badge, label, minusBtn, epText, plusBtn, saveBtn);
  }

  const miniBtnStyle = {
    background: '#1d2822',
    color: '#e6eee8',
    border: '1px solid #33473b',
    borderRadius: '8px',
    width: '24px',
    height: '24px',
    cursor: 'pointer',
    fontSize: '13px',
    fontWeight: '700',
    lineHeight: '1',
  };

  let lastSignature = '';
  function tickDetect() {
    const next = detectFromPage();
    const sig = next ? `${next.title}::${next.episode}::${next.episodeAutoDetected}` : '';
    if (sig !== lastSignature) {
      lastSignature = sig;
      currentDetected = next;
      manualEpisode = null;
      statusText = '';
      renderPill();
      scheduleAutoSync();
    }
  }

  // Respond to popup queries
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'FITPULSE_PAGE_INFO') {
      sendResponse({
        detected: currentDetected ? { ...currentDetected, episode: getActiveEpisode() } : null,
      });
      return true;
    }
    return false;
  });

  tickDetect();
  setInterval(tickDetect, 2500);
})();
