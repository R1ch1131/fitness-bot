export const DAY_KEYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'] as const;
export type DayKey = (typeof DAY_KEYS)[number];

const DAY_NAMES_LONG = [
  'Понедельник',
  'Вторник',
  'Среда',
  'Четверг',
  'Пятница',
  'Суббота',
  'Воскресенье',
];

export interface GMT6Info {
  dateStr: string;
  dateFormatted: string;
  dayKey: DayKey;
  weekdayLong: string;
  weekStart: string;
  weekDates: Record<DayKey, string>;
}

/** Computes current date/week in Asia/Omsk (UTC+6), matching backend TZ. */
export function getGMT6Info(nowDate = new Date()): GMT6Info {
  const utcMs = nowDate.getTime() + nowDate.getTimezoneOffset() * 60_000;
  const gmt6 = new Date(utcMs + 6 * 3_600_000);

  const day = gmt6.getDay(); // 0 = Sun, 1 = Mon...
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const monday = new Date(gmt6);
  monday.setDate(gmt6.getDate() + diffToMonday);

  const fmt = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${dd}`;
  };

  const weekDates = {} as Record<DayKey, string>;
  DAY_KEYS.forEach((key, idx) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + idx);
    weekDates[key] = fmt(d);
  });

  const dayIndex = day === 0 ? 6 : day - 1;
  const dateStr = fmt(gmt6);
  const [y, m, dd] = dateStr.split('-');

  return {
    dateStr,
    dateFormatted: `${dd}.${m}.${y}`,
    dayKey: DAY_KEYS[dayIndex] || 'Пн',
    weekdayLong: DAY_NAMES_LONG[dayIndex] || 'Понедельник',
    weekStart: weekDates['Пн'],
    weekDates,
  };
}

export function shiftIsoDate(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T12:00:00Z`) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

export function formatShortDateRu(isoDate: string): string {
  const parsed = Date.parse(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(parsed)) return isoDate;
  return new Date(parsed).toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

export function formatSleepDuration(minutes: number | null | undefined): string {
  if (minutes == null) return 'Нет данных';
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded} мин`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m ? `${h} ч ${m} мин` : `${h} ч`;
}

export function formatClockOmsk(iso?: string | null): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return '—';
  const utcMs = Date.parse(iso);
  const omsk = new Date(utcMs + 6 * 3_600_000);
  const h = String(omsk.getUTCHours()).padStart(2, '0');
  const m = String(omsk.getUTCMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}
