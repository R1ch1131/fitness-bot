import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { LocalBuiltInSchedule, ReminderItem } from './types';

// Show native banners + sound even when FitPulse is in the foreground.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export async function ensureNotificationPermissions(): Promise<boolean> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('fitpulse-reminders', {
      name: 'Напоминания FitPulse',
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'default',
    });
  }

  const current = await Notifications.getPermissionsAsync();
  if (current.status === 'granted') return true;
  const asked = await Notifications.requestPermissionsAsync({
    ios: {
      allowAlert: true,
      allowBadge: true,
      allowSound: true,
    },
  });
  return asked.status === 'granted';
}

export async function getPermissionGranted(): Promise<boolean> {
  const current = await Notifications.getPermissionsAsync();
  return current.status === 'granted';
}

function parseTime(hhmm: string): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

/**
 * Maps FitPulse weekday index (0 = Mon .. 6 = Sun)
 * to Apple/Expo Calendar weekday (1 = Sun, 2 = Mon .. 7 = Sat).
 */
function toExpoWeekday(fitpulseDay: number): number {
  if (fitpulseDay === 6) return 1; // Sunday
  return fitpulseDay + 2; // Mon(0)->2 .. Sat(5)->7
}

/**
 * Rebuilds all native local iOS/Android notifications from built-in schedule + custom reminders.
 * Runs 100% on-device with exact delivery and zero server/Render/APNs dependency.
 */
export async function syncLocalNotifications(
  builtIn: LocalBuiltInSchedule,
  reminders: ReminderItem[]
): Promise<{ scheduledCount: number; granted: boolean }> {
  const granted = await getPermissionGranted();
  if (!granted) {
    return { scheduledCount: 0, granted: false };
  }

  await Notifications.cancelAllScheduledNotificationsAsync();
  let scheduledCount = 0;

  // 1. Built-in: Gym clothes (Mon–Fri)
  if (builtIn.gymEnabled) {
    const t = parseTime(builtIn.gymTime);
    if (t) {
      for (const day of [0, 1, 2, 3, 4]) {
        await Notifications.scheduleNotificationAsync({
          content: {
            title: 'Пора в зал',
            body: 'Не забудь сменные вещи и тапочки!',
            sound: 'default',
            data: { kind: 'gym' },
          },
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
            weekday: toExpoWeekday(day),
            hour: t.hour,
            minute: t.minute,
            channelId: Platform.OS === 'android' ? 'fitpulse-reminders' : undefined,
          },
        });
        scheduledCount += 1;
      }
    }
  }

  // 2. Built-in: Laundry (daily)
  if (builtIn.laundryEnabled) {
    const t = parseTime(builtIn.laundryTime);
    if (t) {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: 'FitPulse',
          body: 'Вещи после тренировки постирал?',
          sound: 'default',
          data: { kind: 'laundry' },
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DAILY,
          hour: t.hour,
          minute: t.minute,
          channelId: Platform.OS === 'android' ? 'fitpulse-reminders' : undefined,
        },
      });
      scheduledCount += 1;
    }
  }

  // 3. Custom reminders (e.g. water, creatine, reading)
  for (const item of reminders) {
    if (!item.enabled) continue;
    const t = parseTime(item.time);
    if (!t || !item.weekdays.length) continue;

    const uniqueDays = Array.from(new Set(item.weekdays)).filter((d) => d >= 0 && d <= 6);
    if (uniqueDays.length === 7) {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: item.title,
          body: item.body || 'Напоминание FitPulse',
          sound: 'default',
          data: { kind: 'custom', id: item.id },
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DAILY,
          hour: t.hour,
          minute: t.minute,
          channelId: Platform.OS === 'android' ? 'fitpulse-reminders' : undefined,
        },
      });
      scheduledCount += 1;
    } else {
      for (const day of uniqueDays) {
        await Notifications.scheduleNotificationAsync({
          content: {
            title: item.title,
            body: item.body || 'Напоминание FitPulse',
            sound: 'default',
            data: { kind: 'custom', id: item.id },
          },
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
            weekday: toExpoWeekday(day),
            hour: t.hour,
            minute: t.minute,
            channelId: Platform.OS === 'android' ? 'fitpulse-reminders' : undefined,
          },
        });
        scheduledCount += 1;
      }
    }
  }

  return { scheduledCount, granted: true };
}

export async function scheduleTestLocalNotification(delaySeconds = 5): Promise<boolean> {
  const granted = await ensureNotificationPermissions();
  if (!granted) return false;

  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'FitPulse · Тест iOS',
      body: 'Локальные нативные уведомления работают точно в срок — без задержек сервера!',
      sound: 'default',
      data: { kind: 'test' },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: Math.max(1, delaySeconds),
      repeats: false,
      channelId: Platform.OS === 'android' ? 'fitpulse-reminders' : undefined,
    },
  });
  return true;
}

export async function countScheduledLocalNotifications(): Promise<number> {
  const list = await Notifications.getAllScheduledNotificationsAsync();
  return list.length;
}

const STUDY_SPRINT_NOTIF_ID = 'fitpulse-study-sprint-done';

export async function cancelStudySprintNotification(): Promise<void> {
  try {
    await Notifications.cancelScheduledNotificationAsync(STUDY_SPRINT_NOTIF_ID);
  } catch {
    // Non-fatal
  }
}

export async function scheduleStudySprintNotification(minutes: number): Promise<void> {
  try {
    await cancelStudySprintNotification();
    const granted = await getPermissionGranted();
    if (!granted || minutes <= 0) return;
    await Notifications.scheduleNotificationAsync({
      identifier: STUDY_SPRINT_NOTIF_ID,
      content: {
        title: `🐍 Спринт Python (${minutes} мин) завершён!`,
        body: 'Открой FitPulse, чтобы сохранить сессию (таймер не накрутит лишнего).',
        sound: 'default',
        data: { kind: 'study_sprint' },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds: Math.max(60, Math.round(minutes * 60)),
        repeats: false,
        channelId: Platform.OS === 'android' ? 'fitpulse-reminders' : undefined,
      },
    });
  } catch {
    // Non-fatal
  }
}
