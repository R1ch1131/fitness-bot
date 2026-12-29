import { getApiBaseUrl, getHealthKey } from './storage';
import type {
  BookItem,
  BooksResponse,
  CatalogInfo,
  CatalogPosterOption,
  ChatMessage,
  DashboardData,
  EnergyDrink,
  EnergySearchResult,
  HabitsResponse,
  MediaDraft,
  MediaItem,
  ReminderDraft,
  ReminderItem,
  ServerNotificationSettings,
  SleepResponse,
  StudyResponse,
  WeeklyResponse,
} from './types';

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  timeoutMs?: number;
  includeHealthAuth?: boolean;
  explicitHealthToken?: string;
}

async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const baseUrl = await getApiBaseUrl();
  const url = `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  const method = options.method ?? 'GET';
  const maxAttempts = method === 'GET' ? 2 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 25_000);

    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
      };
      if (options.body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      if (options.explicitHealthToken) {
        headers.Authorization = `Bearer ${options.explicitHealthToken}`;
      } else {
        const token = await getHealthKey();
        if (token) headers.Authorization = `Bearer ${token}`;
      }

      const res = await fetch(url, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });

      const contentType = res.headers.get('content-type') || '';
      const text = await res.text();

      const isHtmlWake = contentType.includes('text/html') || text.trimStart().startsWith('<!');
      if ((res.status === 429 || res.status === 502 || res.status === 503 || isHtmlWake) && attempt + 1 < maxAttempts) {
        clearTimeout(timeout);
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }

      if (isHtmlWake) {
        throw new Error('Сервер Render ещё просыпается. Повтори через пару секунд.');
      }

      let json: any = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        if (!res.ok) throw new Error(`Ошибка сервера (${res.status})`);
        throw new Error('Некорректный ответ сервера.');
      }

      if (!res.ok) {
        if (res.status === 429) {
          throw new Error('Слишком много запросов (429). Подожди пару секунд и обнови.');
        }
        const detail = json?.detail || json?.error || `Ошибка сервера (${res.status})`;
        throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
      }

      return json as T;
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw new Error('Сервер не ответил вовремя. Проверь сеть или Render.');
      }
      if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      throw err instanceof Error ? err : new Error('Ошибка сети');
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error('Не удалось связаться с сервером.');
}

export const api = {
  checkHealth: () => apiFetch<{ status: string }>('/health', { timeoutMs: 12_000 }),

  getDashboard: () =>
    apiFetch<DashboardData>('/api/dashboard', {
      includeHealthAuth: true,
      timeoutMs: 90_000,
    }),

  syncIntegrations: () => apiFetch<{ status: string }>('/api/sync', { method: 'POST', timeoutMs: 45_000 }),

  // Habits
  getHabits: () => apiFetch<HabitsResponse>('/api/habits'),
  toggleHabit: (habitId: string, date: string) =>
    apiFetch<{ status: string; habits: HabitsResponse['habits'] }>('/api/habits/toggle', {
      method: 'POST',
      body: { habit_id: habitId, date },
    }),
  addHabit: (title: string, category: string, target_days = 7) =>
    apiFetch<{ status: string; habits: HabitsResponse['habits'] }>('/api/habits', {
      method: 'POST',
      body: { title, category, target_days },
    }),
  deleteHabit: (habitId: string) =>
    apiFetch<{ status: string; habits: HabitsResponse['habits'] }>(
      `/api/habits/${encodeURIComponent(habitId)}`,
      { method: 'DELETE' }
    ),

  // Media / Leisure
  getMedia: () => apiFetch<{ items: MediaItem[] }>('/api/media', { includeHealthAuth: true }),
  createMedia: (draft: MediaDraft) =>
    apiFetch<{ items: MediaItem[] }>('/api/media', {
      method: 'POST',
      body: draft,
      includeHealthAuth: true,
    }),
  updateMedia: (id: string, draft: MediaDraft) =>
    apiFetch<{ items: MediaItem[] }>(`/api/media/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: draft,
      includeHealthAuth: true,
    }),
  deleteMedia: (id: string) =>
    apiFetch<{ items: MediaItem[] }>(`/api/media/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      includeHealthAuth: true,
    }),
  syncSteam: () =>
    apiFetch<{ items: MediaItem[]; synced?: number; message?: string }>('/api/media/steam/sync', {
      method: 'POST',
      timeoutMs: 45_000,
      includeHealthAuth: true,
    }),
  syncShikimori: (username = 'R1ch1131') =>
    apiFetch<{
      items: MediaItem[];
      shikimori_sync?: { username: string; added: number; updated: number; matched: number };
    }>(`/api/media/shikimori/sync?username=${encodeURIComponent(username)}`, {
      method: 'POST',
      timeoutMs: 30_000,
      includeHealthAuth: true,
    }),
  searchGameCovers: (title: string) =>
    apiFetch<{ results: { title: string; image: string }[] }>(
      `/api/media/covers?title=${encodeURIComponent(title)}`,
      { includeHealthAuth: true }
    ),

  // Catalog search (movies, series, anime, books)
  searchCatalog: (kind: 'book' | 'movie' | 'series' | 'anime', title: string, author?: string) =>
    apiFetch<{ results: CatalogInfo[] }>(
      `/api/catalog/search?kind=${encodeURIComponent(kind)}&title=${encodeURIComponent(title)}${
        kind === 'book' && author ? `&author=${encodeURIComponent(author)}` : ''
      }`,
      { includeHealthAuth: true }
    ),
  getCatalogDetails: (kind: 'book' | 'movie' | 'series' | 'anime', externalId: string) =>
    apiFetch<
      CatalogInfo & {
        season_options?: CatalogInfo[];
        poster_state?: string;
        poster_options?: CatalogPosterOption[];
      }
    >(
      `/api/catalog/details?kind=${encodeURIComponent(kind)}&external_id=${encodeURIComponent(externalId)}`,
      { includeHealthAuth: true }
    ),
  findAnimePosters: (externalId: string) =>
    apiFetch<{
      poster_state?: string;
      poster_options?: CatalogPosterOption[];
      image?: string;
      poster_source?: string;
    }>(`/api/catalog/anime-posters?external_id=${encodeURIComponent(externalId)}`, {
      includeHealthAuth: true,
    }),

  // Energy Drinks
  getEnergyDrinks: () =>
    apiFetch<{ items: EnergyDrink[] }>('/api/energy-drinks', { includeHealthAuth: true }),
  createEnergyDrink: (draft: Omit<EnergyDrink, 'id'>) =>
    apiFetch<{ items: EnergyDrink[] }>('/api/energy-drinks', {
      method: 'POST',
      body: draft,
      includeHealthAuth: true,
    }),
  updateEnergyDrink: (id: string, draft: Omit<EnergyDrink, 'id'>) =>
    apiFetch<{ items: EnergyDrink[] }>(`/api/energy-drinks/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: draft,
      includeHealthAuth: true,
    }),
  deleteEnergyDrink: (id: string) =>
    apiFetch<{ items: EnergyDrink[] }>(`/api/energy-drinks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      includeHealthAuth: true,
    }),
  searchEnergyDrinkImages: (title: string) =>
    apiFetch<{ results: EnergySearchResult[] }>(
      `/api/energy-drinks/search?title=${encodeURIComponent(title)}`,
      { includeHealthAuth: true }
    ),

  // Books Library
  getBooks: () => apiFetch<BooksResponse>('/api/books'),
  addBook: (payload: {
    title: string;
    author: string;
    category: string;
    total_pages: number;
    current_page?: number;
    status: 'reading' | 'finished' | 'planned';
    rating?: number;
    notes?: string;
    cover_image?: string | null;
    catalog?: CatalogInfo | null;
  }) => apiFetch<BooksResponse>('/api/books', { method: 'POST', body: payload }),
  updateBook: (id: string, updates: Partial<BookItem>) =>
    apiFetch<BooksResponse>(`/api/books/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: updates,
    }),
  recordBookProgress: (id: string, pagesRead: number) =>
    apiFetch<BooksResponse>(`/api/books/${encodeURIComponent(id)}/progress`, {
      method: 'POST',
      body: { pages_read: pagesRead },
    }),
  deleteBook: (id: string) =>
    apiFetch<BooksResponse>(`/api/books/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Weekly & Sleep
  getWeekly: (weekStart?: string) =>
    apiFetch<WeeklyResponse>(
      weekStart ? `/api/weekly?week_start=${encodeURIComponent(weekStart)}` : '/api/weekly',
      { includeHealthAuth: true, timeoutMs: 60_000 }
    ),
  getWeeklyImageInfo: async (weekStart: string) => {
    const baseUrl = await getApiBaseUrl();
    const token = await getHealthKey();
    return {
      uri: `${baseUrl}/api/weekly/image?week_start=${encodeURIComponent(weekStart)}`,
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    };
  },
  getSleep: (weekStart: string, explicitToken?: string) =>
    apiFetch<SleepResponse>(`/api/health/sleep?week_start=${encodeURIComponent(weekStart)}`, {
      includeHealthAuth: !explicitToken,
      explicitHealthToken: explicitToken,
    }),

  // Notifications / Reminders (synced with server for backup + Telegram config)
  getServerNotificationSettings: () =>
    apiFetch<{ status: string; settings: ServerNotificationSettings; schedule?: any }>(
      '/api/notifications/settings'
    ),
  saveServerNotificationSettings: (settings: ServerNotificationSettings) =>
    apiFetch<{ status: string; settings: ServerNotificationSettings }>(
      '/api/notifications/settings',
      { method: 'POST', body: settings }
    ),
  getReminders: () =>
    apiFetch<{ status: string; reminders: ReminderItem[] }>('/api/notifications/reminders'),
  createReminder: (draft: ReminderDraft) =>
    apiFetch<{ status: string; reminders: ReminderItem[] }>('/api/notifications/reminders', {
      method: 'POST',
      body: draft,
    }),
  updateReminder: (id: string, draft: ReminderDraft) =>
    apiFetch<{ status: string; reminders: ReminderItem[] }>(
      `/api/notifications/reminders/${encodeURIComponent(id)}`,
      { method: 'PUT', body: draft }
    ),
  deleteReminder: (id: string) =>
    apiFetch<{ status: string; reminders: ReminderItem[] }>(
      `/api/notifications/reminders/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  // Python / Coding Study Tracker
  getStudy: (weekStart?: string) =>
    apiFetch<StudyResponse>(
      weekStart ? `/api/study?week_start=${encodeURIComponent(weekStart)}` : '/api/study',
      { includeHealthAuth: true }
    ),
  startStudyTimer: (topic = 'Python', plannedMinutes?: number | null) =>
    apiFetch<StudyResponse>('/api/study/timer/start', {
      method: 'POST',
      body: plannedMinutes ? { topic, planned_minutes: plannedMinutes } : { topic },
      includeHealthAuth: true,
    }),
  pauseStudyTimer: () =>
    apiFetch<StudyResponse>('/api/study/timer/pause', {
      method: 'POST',
      includeHealthAuth: true,
    }),
  stopStudyTimer: (topic?: string, overrideMinutes?: number) =>
    apiFetch<StudyResponse>('/api/study/timer/stop', {
      method: 'POST',
      body: {
        ...(topic ? { topic } : {}),
        ...(overrideMinutes ? { override_minutes: overrideMinutes } : {}),
      },
      includeHealthAuth: true,
    }),
  discardStudyTimer: () =>
    apiFetch<StudyResponse>('/api/study/timer/discard', {
      method: 'POST',
      includeHealthAuth: true,
    }),
  logManualStudy: (minutes: number, topic = 'Python', date?: string) =>
    apiFetch<StudyResponse>('/api/study/log', {
      method: 'POST',
      body: { minutes, topic, date },
      includeHealthAuth: true,
    }),
  deleteStudySession: (sessionId: string) =>
    apiFetch<StudyResponse>(`/api/study/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      includeHealthAuth: true,
    }),
  updateStudyGoal: (dailyGoalMinutes: number) =>
    apiFetch<StudyResponse>('/api/study/goal', {
      method: 'PUT',
      body: { daily_goal_minutes: dailyGoalMinutes },
      includeHealthAuth: true,
    }),

  // AI Coach Chat
  getChatHistory: () =>
    apiFetch<{ messages: ChatMessage[] }>('/api/chat/history', { includeHealthAuth: true }),
  saveChatHistory: (messages: ChatMessage[], clear = false) =>
    apiFetch<{ status: string; messages?: ChatMessage[] }>('/api/chat/history', {
      method: 'POST',
      body: { messages, clear },
      includeHealthAuth: true,
    }),
  sendChatMessage: (message: string, history: { role: string; text: string }[]) =>
    apiFetch<{ reply: string }>('/api/chat', {
      method: 'POST',
      body: { message, history },
      timeoutMs: 90_000,
      includeHealthAuth: true,
    }),
};
