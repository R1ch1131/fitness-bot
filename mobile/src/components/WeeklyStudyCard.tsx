import React, { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { api } from '../api';
import { DAY_KEYS, formatClockOmsk } from '../dateUtils';
import { colors, radius } from '../theme';
import type { StudyResponse } from '../types';
import { formatDurationRu } from './StudyCard';

interface Props {
  study: StudyResponse | null;
  onStudyChanged: (next: StudyResponse) => void;
}

function formatCompactHm(seconds: number): string {
  if (!seconds || seconds < 60) return '—';
  const totalMin = Math.round(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = String(totalMin % 60).padStart(2, '0');
  return `${h}:${m}`;
}

function formatDayHeaderRu(isoDate: string): string {
  const ms = Date.parse(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(ms)) return isoDate;
  return new Date(ms).toLocaleDateString('ru-RU', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
}

function focusColor(score: number): string {
  if (score >= 80) return colors.accent;
  if (score >= 60) return colors.gold;
  return '#e67e73';
}

export const WeeklyStudyCard: React.FC<Props> = ({ study, onStudyChanged }) => {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  if (!study) return null;

  const days = study.week.days || [];
  const defaultDay =
    days.find((d) => d.date === study.today.date) ||
    [...days].reverse().find((d) => d.total_seconds > 0) ||
    days[0];
  const activeDate =
    selectedDate && days.some((d) => d.date === selectedDate)
      ? selectedDate
      : defaultDay?.date || study.today.date;
  const activeDay = days.find((d) => d.date === activeDate) || study.today;

  const goalMin = study.daily_goal_minutes || 30;
  const goalSec = goalMin * 60;
  const maxDaySec = Math.max(goalSec, ...days.map((d) => d.total_seconds || 0));
  const allTimeHours = (study.all_time.total_seconds / 3600).toFixed(1);
  const level = study.all_time.level;

  const handleDeleteSession = (sessionId: string, topic: string) => {
    Alert.alert('Удалить запись?', `Сессия «${topic}» будет удалена из статистики.`, [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Удалить',
        style: 'destructive',
        onPress: async () => {
          setDeletingId(sessionId);
          try {
            const next = await api.deleteStudySession(sessionId);
            onStudyChanged(next);
          } catch (e: any) {
            Alert.alert('Ошибка', e?.message || 'Не удалось удалить запись.');
          } finally {
            setDeletingId(null);
          }
        },
      },
    ]);
  };

  const dayTopics = activeDay.topics || [];
  const dayLongest = activeDay.longest_block_seconds || 0;
  const dayDistractions = activeDay.distractions || 0;
  const dayFocus = activeDay.focus_score ?? null;

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.iconBadge}>
          <Ionicons name="code-slash" size={18} color="#6bb9f0" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Учёба · Python</Text>
          <Text style={styles.sub}>
            Всего {allTimeHours} ч · 🔥 стрик {study.all_time.current_streak} дн. (рекорд {study.all_time.best_streak})
          </Text>
        </View>
        {level ? (
          <View style={styles.levelBadge}>
            <Text style={styles.levelBadgeText}>Lvl {level.level}</Text>
          </View>
        ) : null}
      </View>

      {/* Python Developer Level Progression */}
      {level ? (
        <View style={styles.levelBox}>
          <View style={styles.splitRow}>
            <Text style={styles.levelTitle} numberOfLines={1}>
              Lvl {level.level} · {level.title}
            </Text>
            <Text style={styles.mutedSmall}>
              {level.next_title
                ? `до «${level.next_title}»: ${formatDurationRu(level.seconds_to_next)}`
                : 'Максимальный уровень'}
            </Text>
          </View>
          <View style={styles.levelTrack}>
            <View style={[styles.levelFill, { width: `${level.progress_pct}%` }]} />
          </View>
        </View>
      ) : null}

      <View style={styles.summaryRow}>
        <View>
          <Text style={styles.eyebrow}>ЗА НЕДЕЛЮ</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 }}>
            <Text style={styles.bigTotal}>{formatDurationRu(study.week.total_seconds)}</Text>
            {study.week.focus_score != null ? (
              <View style={styles.focusBadge}>
                <Text style={[styles.focusBadgeText, { color: focusColor(study.week.focus_score) }]}>
                  🎯 {study.week.focus_score}%
                </Text>
              </View>
            ) : null}
          </View>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <Text style={styles.daysCount}>{study.week.active_days} / 7</Text>
          <Text style={styles.mutedSmall}>дней с учёбой</Text>
        </View>
      </View>

      {/* Interactive 7-day selector with mini bar heights */}
      <View style={styles.daysRow}>
        {days.map((d, idx) => {
          const isSelected = d.date === activeDate;
          const barRatio = Math.min(1, d.total_seconds / Math.max(1, maxDaySec));
          return (
            <Pressable
              key={d.date}
              style={[
                styles.dayPill,
                isSelected && styles.dayPillSelected,
                d.goal_reached && !isSelected && styles.dayPillGoal,
              ]}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setSelectedDate(d.date);
              }}
            >
              <Text style={[styles.dayWk, isSelected && styles.dayTextSel]}>
                {DAY_KEYS[idx] || ''}
              </Text>
              <Text style={[styles.dayNum, isSelected && styles.dayTextSel]}>
                {d.date.slice(8)}
              </Text>
              <View style={styles.miniBarTrack}>
                <View
                  style={[
                    styles.miniBarFill,
                    {
                      height: `${Math.max(d.total_seconds > 0 ? 15 : 0, Math.round(barRatio * 100))}%`,
                      backgroundColor: d.goal_reached ? colors.accent : '#6bb9f0',
                    },
                  ]}
                />
              </View>
              <Text
                style={[
                  styles.dayVal,
                  isSelected && styles.dayTextSel,
                  d.goal_reached && !isSelected && { color: colors.accent },
                ]}
              >
                {formatCompactHm(d.total_seconds)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Selected Day Breakdown */}
      <View style={styles.detailCard}>
        <View style={styles.splitRow}>
          <Text style={styles.detailDate}>{formatDayHeaderRu(activeDay.date)}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {dayFocus != null ? (
              <View style={styles.focusMiniPill}>
                <Text style={[styles.focusMiniText, { color: focusColor(dayFocus) }]}>
                  Фокус {dayFocus}%
                </Text>
              </View>
            ) : null}
            <Text style={styles.detailTotal}>{formatDurationRu(activeDay.total_seconds)}</Text>
          </View>
        </View>

        <View style={styles.tilesRow}>
          <View style={styles.tile}>
            <Text style={styles.tileLbl}>💻 Авто с ПК</Text>
            <Text style={styles.tileVal}>{formatDurationRu(activeDay.pc_auto_seconds)}</Text>
          </View>
          <View style={styles.tile}>
            <Text style={styles.tileLbl}>⏱ Таймер / вручную</Text>
            <Text style={styles.tileVal}>{formatDurationRu(activeDay.manual_seconds)}</Text>
          </View>
        </View>

        {(dayLongest > 0 || activeDay.pc_auto_seconds > 0) && (
          <View style={styles.tilesRow}>
            <View style={styles.tile}>
              <Text style={styles.tileLbl}>⚡ Лучший фокус-блок</Text>
              <Text style={styles.tileVal}>{formatDurationRu(dayLongest)}</Text>
            </View>
            <View style={styles.tile}>
              <Text style={styles.tileLbl}>🔀 Отвлечения на ПК</Text>
              <Text
                style={[
                  styles.tileVal,
                  dayDistractions === 0 && activeDay.pc_auto_seconds > 0
                    ? { color: colors.accent }
                    : dayDistractions >= 6
                      ? { color: '#e67e73' }
                      : null,
                ]}
              >
                {activeDay.pc_auto_seconds > 0
                  ? dayDistractions === 0
                    ? '0 · чисто'
                    : `${dayDistractions} раз`
                  : '—'}
              </Text>
            </View>
          </View>
        )}

        {dayTopics.length > 0 && (
          <View style={styles.listBlock}>
            <Text style={styles.eyebrow}>ТЕМЫ И ФАЙЛЫ ДНЯ</Text>
            <View style={styles.topicsWrap}>
              {dayTopics.slice(0, 6).map((t) => (
                <View key={t.label} style={styles.topicChip}>
                  <Text style={styles.topicChipLabel} numberOfLines={1}>
                    {t.label}
                  </Text>
                  <Text style={styles.topicChipVal}>{formatDurationRu(t.seconds)}</Text>
                </View>
              ))}
            </View>
          </View>
        )}

        {activeDay.sources.length > 0 && (
          <View style={styles.listBlock}>
            <Text style={styles.eyebrow}>АКТИВНОСТЬ НА ПК</Text>
            {activeDay.sources.slice(0, 5).map((src) => (
              <View key={src.label} style={styles.sourceRow}>
                <Text style={styles.sourceLabel} numberOfLines={1}>
                  {src.label}
                </Text>
                <Text style={styles.sourceVal}>{formatDurationRu(src.seconds)}</Text>
              </View>
            ))}
          </View>
        )}

        {activeDay.sessions.length > 0 && (
          <View style={styles.listBlock}>
            <Text style={styles.eyebrow}>СЕССИИ ТАЙМЕРА</Text>
            {activeDay.sessions.slice(0, 6).map((sess) => (
              <View key={sess.id} style={styles.sessionRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.sourceLabel} numberOfLines={1}>
                    {sess.topic || 'Python'}
                  </Text>
                  <Text style={styles.mutedSmall}>
                    {formatClockOmsk(sess.started_at)} – {formatClockOmsk(sess.ended_at)} ·{' '}
                    {sess.source === 'timer' ? 'таймер' : 'вручную'}
                  </Text>
                </View>
                <Text style={styles.sourceVal}>{formatDurationRu(sess.seconds)}</Text>
                <Pressable
                  onPress={() => handleDeleteSession(sess.id, sess.topic || 'Python')}
                  disabled={deletingId === sess.id}
                  hitSlop={8}
                  style={{ paddingLeft: 6 }}
                >
                  <Ionicons name="trash-outline" size={14} color={colors.textMuted} />
                </Pressable>
              </View>
            ))}
          </View>
        )}

        {activeDay.total_seconds === 0 && (
          <Text style={styles.mutedSmall}>За этот день записей учёбы нет.</Text>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    gap: 12,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  iconBadge: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: 'rgba(107, 185, 240, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(107, 185, 240, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 16, fontWeight: '700', color: colors.text },
  sub: { fontSize: 11, color: colors.textMuted, marginTop: 1 },
  levelBadge: {
    backgroundColor: 'rgba(107, 185, 240, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(107, 185, 240, 0.4)',
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  levelBadgeText: { fontSize: 11, fontWeight: '800', color: '#8ccdf7' },
  levelBox: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    padding: 10,
    gap: 6,
  },
  levelTitle: { fontSize: 12, fontWeight: '700', color: colors.text, flex: 1 },
  levelTrack: {
    height: 5,
    borderRadius: 4,
    backgroundColor: colors.bg,
    overflow: 'hidden',
  },
  levelFill: {
    height: '100%',
    borderRadius: 4,
    backgroundColor: '#6bb9f0',
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
  },
  eyebrow: { fontSize: 10, letterSpacing: 1, color: colors.textMuted, fontWeight: '700' },
  bigTotal: { fontSize: 28, fontWeight: '800', color: '#8ccdf7' },
  focusBadge: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  focusBadgeText: { fontSize: 11, fontWeight: '700' },
  focusMiniPill: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    borderRadius: radius.pill,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  focusMiniText: { fontSize: 10, fontWeight: '700' },
  daysCount: { fontSize: 16, fontWeight: '700', color: colors.text },
  mutedSmall: { fontSize: 11, color: colors.textMuted },
  daysRow: { flexDirection: 'row', gap: 5 },
  dayPill: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 2,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    gap: 3,
  },
  dayPillSelected: {
    backgroundColor: 'rgba(107, 185, 240, 0.16)',
    borderColor: '#6bb9f0',
  },
  dayPillGoal: {
    borderColor: 'rgba(121, 197, 166, 0.4)',
  },
  dayWk: { fontSize: 10, color: colors.textMuted, fontWeight: '600' },
  dayNum: { fontSize: 12, color: colors.text, fontWeight: '700' },
  dayVal: { fontSize: 10, color: colors.textSecondary, fontWeight: '600' },
  dayTextSel: { color: '#ffffff' },
  miniBarTrack: {
    width: 6,
    height: 22,
    borderRadius: 3,
    backgroundColor: colors.bg,
    justifyContent: 'flex-end',
    overflow: 'hidden',
    marginVertical: 2,
  },
  miniBarFill: { width: '100%', borderRadius: 3 },
  detailCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    padding: 12,
    gap: 10,
  },
  splitRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  detailDate: { fontSize: 13, fontWeight: '700', color: colors.text, textTransform: 'capitalize' },
  detailTotal: { fontSize: 15, fontWeight: '800', color: '#8ccdf7' },
  tilesRow: { flexDirection: 'row', gap: 8 },
  tile: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    padding: 10,
    gap: 3,
  },
  tileLbl: { fontSize: 11, color: colors.textMuted, fontWeight: '600' },
  tileVal: { fontSize: 14, fontWeight: '700', color: colors.text },
  listBlock: { gap: 6, paddingTop: 6, borderTopWidth: 1, borderColor: colors.borderSoft },
  topicsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  topicChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    borderRadius: radius.pill,
    paddingHorizontal: 9,
    paddingVertical: 5,
    maxWidth: '100%',
  },
  topicChipLabel: { fontSize: 11, color: colors.text, fontWeight: '600', maxWidth: 155 },
  topicChipVal: { fontSize: 11, color: '#8ccdf7', fontWeight: '700' },
  sourceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sourceLabel: { flex: 1, fontSize: 12, color: colors.text, fontWeight: '600' },
  sourceVal: { fontSize: 12, color: colors.accent, fontWeight: '700' },
});
