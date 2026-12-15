const titleEl = document.getElementById('title');
const epEl = document.getElementById('episode');
const totalEl = document.getElementById('total');
const statusEl = document.getElementById('status');
const autoSyncEl = document.getElementById('autoSync');
const serverUrlEl = document.getElementById('serverUrl');
let detectedCover = null;

chrome.runtime.sendMessage({ type: 'FITPULSE_GET_STATE' }, (state) => {
  if (!state?.ok) return;
  autoSyncEl.checked = !!state.autoSync;
  serverUrlEl.value = state.serverUrl || 'https://fitness-bot-9f8m.onrender.com';
  if (state.lastSynced) {
    statusEl.textContent = `Последняя запись: ${state.lastSynced.title} · ${state.lastSynced.episode} сер.`;
  }
});

chrome.tabs?.query({ active: true, currentWindow: true }, (tabs) => {
  const tab = tabs?.[0];
  if (!tab?.id) return;
  chrome.tabs.sendMessage(tab.id, { type: 'FITPULSE_PAGE_INFO' }, (res) => {
    if (chrome.runtime.lastError || !res?.detected) return;
    titleEl.value = res.detected.title || '';
    epEl.value = String(res.detected.episode || 1);
    if (res.detected.total) totalEl.value = String(res.detected.total);
    detectedCover = res.detected.coverImage || null;
  });
});

document.getElementById('syncBtn').addEventListener('click', () => {
  const title = titleEl.value.trim();
  const episode = parseInt(epEl.value, 10);
  const total = totalEl.value.trim() ? parseInt(totalEl.value, 10) : null;
  if (!title || !Number.isFinite(episode) || episode < 1) {
    statusEl.textContent = 'Укажи название и номер серии.';
    return;
  }
  statusEl.textContent = 'Отправляем в FitPulse…';
  chrome.runtime.sendMessage(
    {
      type: 'FITPULSE_SYNC_EPISODE',
      payload: { title, episode, total, coverImage: detectedCover },
    },
    (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        statusEl.textContent = res?.error || 'Не удалось сохранить.';
      } else {
        statusEl.textContent = `✓ Сохранено: ${title} (${episode} сер.)`;
      }
    }
  );
});

document.getElementById('saveCfg').addEventListener('click', async () => {
  const serverUrl = serverUrlEl.value.trim().replace(/\/+$/, '') || 'https://fitness-bot-9f8m.onrender.com';
  await chrome.storage.local.set({ serverUrl, autoSync: autoSyncEl.checked });
  statusEl.textContent = 'Настройки сохранены.';
});
