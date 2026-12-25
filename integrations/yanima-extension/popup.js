const selectEl = document.getElementById('animeSelect');
const epEl = document.getElementById('episode');
const totalEl = document.getElementById('total');
const statusEl = document.getElementById('status');
const autoSyncEl = document.getElementById('autoSync');
const serverUrlEl = document.getElementById('serverUrl');
const apiTokenEl = document.getElementById('apiToken');

let animeList = [];
let detectedPageKey = '';

function populateSelect(list, selectedId) {
  animeList = list || [];
  selectEl.innerHTML = '';
  if (!animeList.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Список аниме пуст';
    selectEl.appendChild(opt);
    return;
  }
  for (const item of animeList) {
    const opt = document.createElement('option');
    opt.value = item.id;
    const prog = item.total ? `${item.progress}/${item.total}` : `${item.progress}`;
    opt.textContent = `${item.title} (${prog})`;
    if (item.id === selectedId) opt.selected = true;
    selectEl.appendChild(opt);
  }
}

selectEl.addEventListener('change', () => {
  const chosen = animeList.find((a) => a.id === selectEl.value);
  if (chosen) {
    const nextEp = (chosen.progress || 0) + 1;
    epEl.value = String(chosen.total ? Math.min(chosen.total, nextEp) : nextEp);
    totalEl.value = chosen.total ? String(chosen.total) : '';
  }
});

chrome.runtime.sendMessage({ type: 'FITPULSE_GET_STATE' }, (state) => {
  if (!state?.ok) return;
  autoSyncEl.checked = !!state.autoSync;
  serverUrlEl.value = state.serverUrl || 'https://fitness-bot-9f8m.onrender.com';
  if (apiTokenEl) apiTokenEl.value = state.apiToken || '';
  if (state.lastSynced) {
    statusEl.textContent = `Последняя запись: ${state.lastSynced.title} · ${state.lastSynced.episode} сер.`;
  }
});

function refreshAnimeListInPopup(afterSave = false) {
  chrome.runtime.sendMessage({ type: 'FITPULSE_GET_ANIME_LIST' }, (listRes) => {
    const freshList = listRes?.animeList || [];
    if (listRes?.authError) {
      statusEl.style.color = '#f3b0b8';
      statusEl.textContent = listRes.authError;
    } else if (afterSave) {
      statusEl.style.color = '#79c5a6';
      statusEl.textContent = `✓ Ключ принят! Загружено аниме: ${freshList.length}`;
    }
    chrome.tabs?.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs?.[0];
      if (!tab?.id) {
        populateSelect(freshList, freshList[0]?.id || '');
        return;
      }
      chrome.tabs.sendMessage(tab.id, { type: 'FITPULSE_PAGE_INFO' }, (res) => {
        if (chrome.runtime.lastError || !res?.detected) {
          const first = freshList[0];
          populateSelect(freshList, first?.id || '');
          if (first) {
            epEl.value = String(first.total ? Math.min(first.total, (first.progress || 0) + 1) : (first.progress || 0) + 1);
            totalEl.value = first.total ? String(first.total) : '';
          }
          return;
        }
        detectedPageKey = res.detected.pageKey || '';
        const chosenId = res.detected.itemId || freshList[0]?.id || '';
        populateSelect(freshList, chosenId);
        epEl.value = String(res.detected.episode || 1);
        if (res.detected.total) totalEl.value = String(res.detected.total);
      });
    });
  });
}

refreshAnimeListInPopup(false);

document.getElementById('syncBtn').addEventListener('click', () => {
  const itemId = selectEl.value;
  const chosen = animeList.find((a) => a.id === itemId);
  const episode = parseInt(epEl.value, 10);
  const total = totalEl.value.trim() ? parseInt(totalEl.value, 10) : null;
  if (!chosen || !Number.isFinite(episode) || episode < 1) {
    statusEl.textContent = 'Выбери аниме из списка и укажи номер серии.';
    return;
  }
  if (detectedPageKey) {
    chrome.runtime.sendMessage({ type: 'FITPULSE_SAVE_BINDING', pageKey: detectedPageKey, itemId: chosen.id });
  }
  statusEl.textContent = 'Обновляем в FitPulse…';
  chrome.runtime.sendMessage(
    {
      type: 'FITPULSE_SYNC_EPISODE',
      payload: {
        itemId: chosen.id,
        title: chosen.title,
        episode,
        total,
        createIfMissing: false,
        force: true,
      },
    },
    (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        statusEl.textContent = res?.error || 'Не удалось обновить.';
      } else {
        if (Array.isArray(res.animeList)) populateSelect(res.animeList, chosen.id);
        statusEl.textContent = `✓ ${chosen.title}: ${res.item?.progress ?? episode} сер.`;
      }
    }
  );
});

document.getElementById('saveCfg').addEventListener('click', async () => {
  const serverUrl = serverUrlEl.value.trim().replace(/\/+$/, '') || 'https://fitness-bot-9f8m.onrender.com';
  const apiToken = (apiTokenEl?.value || '').trim();
  await chrome.storage.local.set({ serverUrl, apiToken, autoSync: autoSyncEl.checked });
  statusEl.style.color = '#79c5a6';
  statusEl.textContent = 'Проверяем ключ…';
  refreshAnimeListInPopup(true);
});
