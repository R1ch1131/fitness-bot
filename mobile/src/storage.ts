import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_API_BASE_URL } from './config';
import type { LocalBuiltInSchedule, ReminderItem } from './types';

const KEYS = {
  apiBaseUrl: 'fitpulse_api_base_url',
  healthKey: 'fitpulse_health_import_token',
  dashboard: 'fitpulse_snapshot_dashboard',
  habits: 'fitpulse_snapshot_habits',
  media: 'fitpulse_snapshot_media',
  books: 'fitpulse_snapshot_books',
  energy: 'fitpulse_snapshot_energy',
  weekly: 'fitpulse_snapshot_weekly',
  study: 'fitpulse_snapshot_study',
  localSchedule: 'fitpulse_local_builtin_schedule_v1',
  localReminders: 'fitpulse_local_reminders_v1',
  chatHistory: 'fitpulse_coach_chat_history_v1',
} as const;

export const DEFAULT_LOCAL_SCHEDULE: LocalBuiltInSchedule = {
  gymEnabled: true,
  gymTime: '08:30',
  laundryEnabled: true,
  laundryTime: '22:00',
};

export async function readJson<T>(key: keyof typeof KEYS, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(KEYS[key]);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function writeJson<T>(key: keyof typeof KEYS, value: T): Promise<void> {
  try {
    await AsyncStorage.setItem(KEYS[key], JSON.stringify(value));
  } catch {
    // Non-fatal local cache failure
  }
}

export async function getApiBaseUrl(): Promise<string> {
  try {
    const saved = await AsyncStorage.getItem(KEYS.apiBaseUrl);
    return saved?.trim() ? saved.trim().replace(/\/+$/, '') : DEFAULT_API_BASE_URL;
  } catch {
    return DEFAULT_API_BASE_URL;
  }
}

export async function setApiBaseUrl(url: string): Promise<string> {
  const clean = url.trim().replace(/\/+$/, '') || DEFAULT_API_BASE_URL;
  await AsyncStorage.setItem(KEYS.apiBaseUrl, clean);
  return clean;
}

export async function getHealthKey(): Promise<string> {
  try {
    return (await AsyncStorage.getItem(KEYS.healthKey))?.trim() || '';
  } catch {
    return '';
  }
}

export async function setHealthKey(token: string): Promise<void> {
  const clean = token.trim();
  if (clean) {
    await AsyncStorage.setItem(KEYS.healthKey, clean);
  } else {
    await AsyncStorage.removeItem(KEYS.healthKey);
  }
}

export async function getLocalSchedule(): Promise<LocalBuiltInSchedule> {
  return readJson<LocalBuiltInSchedule>('localSchedule', DEFAULT_LOCAL_SCHEDULE);
}

export async function saveLocalSchedule(schedule: LocalBuiltInSchedule): Promise<void> {
  await writeJson('localSchedule', schedule);
}

export async function getLocalReminders(): Promise<ReminderItem[]> {
  return readJson<ReminderItem[]>('localReminders', []);
}

export async function saveLocalReminders(reminders: ReminderItem[]): Promise<void> {
  await writeJson('localReminders', reminders);
}
