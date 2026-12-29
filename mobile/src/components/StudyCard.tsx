import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { api } from '../api';
import {
  cancelStudySprintNotification,
  scheduleStudySprintNotification,
} from '../notifications';
import { colors, radius } from '../theme';
import type { StudyResponse } from '../types';

interface Props {
  study: StudyResponse | null;
  selectedDateStr: string;
  isViewingToday: boolean;
  onStudyChanged: (next: StudyResponse, refreshHabits?: boolean) => void;
}

const SPRINT_PRESETS: { label: string; minutes: number | null }[] = [
  { label: '25м', minutes: 25 },
  { label: '45м', minutes: 45 },
  { label: '60м', minutes: 60 },
  { label: 'Свободный', minutes: null },
];

export function formatDurationRu(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0 && m > 0) return `${h} ч ${m} мин`;
  if (h > 0) return `${h} ч`;
  if (m > 0) return `${m} мин`;
  if (sec > 0) return `${sec} сек`;
  return '0 мин';
}

function formatClockStopwatch(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

function focusColor(score: number): string {
  if (score >= 80) return colors.accent;
  if (score >= 60) return colors.gold;
  return '#e67e73';
}

export const StudyCard: React.FC<Props> = ({
  study,
  selectedDateStr,
  isViewingToday,
  onStudyChanged,
}) => {
  const [busy, setBusy] = useState(false);
  const [tickOffset, setTickOffset] = useState(0);
  const [selectedSprint, setSelectedSprint] = useState<number | null>(25);
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualMinutes, setManualMinutes] = useState('30');
  const [manualTopic, setManualTopic] = useState('Python');
  const [goalModalOpen, setGoalModalOpen] = useState(false);
  const [goalInput, setGoalInput] = useState(String(study?.daily_goal_minutes || 30));
  const [confirmLongModalOpen, setConfirmLongModalOpen] = useState(false);

  const timer = study?.active_timer || null;
  const timerRunning = Boolean(timer && !timer.paused);

  // Sync local 1s ticker whenever server snapshot refreshes
  useEffect(() => {
    setTickOffset(0);
    if (!timerRunning) return;
    const id = setInterval(() => {
      setTickOffset((v) => v + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [timerRunning, study?.as_of]);

  useEffect(() => {
    if (study?.daily_goal_minutes) {
      setGoalInput(String(study.daily_goal_minutes));
    }
  }, [study?.daily_goal_minutes]);

  const liveTimerSeconds = timer
    ? Math.min(3 * 3600, Math.max(0, timer.elapsed_seconds + (timerRunning ? tickOffset : 0)))
    : 0;

  const dayData = isViewingToday
    ? study?.today || null
    : study?.week?.days?.find((d) => d.date === selectedDateStr) || null;

  const baseDaySeconds = dayData?.total_seconds || 0;
  const displayDaySeconds = isViewingToday ? baseDaySeconds + liveTimerSeconds : baseDaySeconds;
  const goalMin = study?.daily_goal_minutes || 30;
  const goalSec = goalMin * 60;
  const goalPct = Math.min(100, Math.round((displayDaySeconds / Math.max(1, goalSec)) * 100));
  const goalReached = displayDaySeconds >= goalSec;

  const pcActive = Boolean(study?.pc_status?.active_now);
  const pcIdle = Boolean(study?.pc_status?.idle && !pcActive);
  const pcApp = study?.pc_status?.app || 'ПК';
  const pcTopic = study?.pc_status?.topic || null;

  const dayFocus = dayData?.focus_score ?? null;
  const dayLongest = dayData?.longest_block_seconds || 0;
  const dayTopics = dayData?.topics || [];
  const level = study?.all_time?.level || null;

  const plannedMin = timer?.planned_minutes ?? null;
  const sprintTotalSec = plannedMin ? plannedMin * 60 : 0;
  const sprintRemainingSec = plannedMin ? Math.max(0, sprintTotalSec - liveTimerSeconds) : 0;
  const sprintOvertimeSec = plannedMin ? Math.max(0, liveTimerSeconds - sprintTotalSec) : 0;
  const isSuspiciousLong = Boolean(
    timer &&
      (liveTimerSeconds >= 90 * 60 ||
        (plannedMin != null && liveTimerSeconds >= (plannedMin + 25) * 60))
  );

  const runAction = async (fn: () => Promise<StudyResponse>, refreshHabits = false) => {
    if (busy) return;
    setBusy(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      const next = await fn();
      onStudyChanged(next, refreshHabits);
      if (refreshHabits) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      }
    } catch (e: any) {
      Alert.alert('Таймер учёбы', e?.message || 'Не удалось связаться с сервером.');
    } finally {
      setBusy(false);
    }
  };

  const handleStartTimer = async () => {
    await runAction(() => api.startStudyTimer('Python', selectedSprint), false);
    if (selectedSprint) {
      void scheduleStudySprintNotification(selectedSprint);
    }
  };

  const handleTogglePause = async () => {
    if (!timer) return;
    if (timer.paused) {
      await runAction(() => api.startStudyTimer(timer.topic, timer.planned_minutes), false);
      if (timer.planned_minutes) {
        const remMin = Math.ceil(Math.max(60, timer.planned_minutes * 60 - liveTimerSeconds) / 60);
        void scheduleStudySprintNotification(remMin);
      }
    } else {
      await runAction(() => api.pauseStudyTimer(), false);
      void cancelStudySprintNotification();
    }
  };

  const handleStopTap = () => {
    if (isSuspiciousLong) {
      setConfirmLongModalOpen(true);
      return;
    }
    void cancelStudySprintNotification();
    void runAction(() => api.stopStudyTimer(), true);
  };

  const handleStopWithOverride = async (overrideMinutes?: number) => {
    setConfirmLongModalOpen(false);
    void cancelStudySprintNotification();
    await runAction(() => api.stopStudyTimer(undefined, overrideMinutes), true);
  };

  const handleSaveManual = async () => {
    const mins = parseFloat(manualMinutes.replace(',', '.'));
    if (!Number.isFinite(mins) || mins <= 0 || mins > 720) {
      Alert.alert('Укажи минуты', 'Введи число от 1 до 720 минут.');
      return;
    }
    await runAction(
      () => api.logManualStudy(mins, manualTopic.trim() || 'Python', selectedDateStr || undefined),
      true
    );
    setManualModalOpen(false);
  };

  const handleSaveGoal = async () => {
    const mins = parseInt(goalInput, 10);
    if (!Number.isFinite(mins) || mins < 5 || mins > 480) {
      Alert.alert('Цель дня', 'Укажи цель от 5 до 480 минут.');
      return;
    }
    await runAction(() => api.updateStudyGoal(mins), true);
    setGoalModalOpen(false);
  };

  const handleDiscardTimer = () => {
    Alert.alert('Сбросить таймер?', 'Текущая сессия не будет сохранена.', [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Сбросить',
        style: 'destructive',
        onPress: () => {
          setConfirmLongModalOpen(false);
          void cancelStudySprintNotification();
          void runAction(() => api.discardStudyTimer(), false);
        },
      },
    ]);
  };

  const weekSec = (study?.week?.total_seconds || 0) + liveTimerSeconds;
  const allTimeHrs = (((study?.all_time?.total_seconds || 0) + liveTimerSeconds) / 3600).toFixed(1);
  const streak = study?.all_time?.current_streak || 0;

  // Subtitle line explaining real live status or topics
  let subtitleText = `Умный ПК-трекер отбрасывает простой (AFK) · при ${goalMin} мин привычка закроется сама`;
  if (timer && isViewingToday) {
    if (plannedMin) {
      subtitleText =
        sprintRemainingSec > 0
          ? `Спринт ${plannedMin} мин · осталось ${formatClockStopwatch(sprintRemainingSec)}`
          : `Спринт ${plannedMin} мин выполнен! (+${formatClockStopwatch(sprintOvertimeSec)} сверх)`;
    } else {
      subtitleText = `Всего за сегодня: ${formatDurationRu(displayDaySeconds)} · Тема: ${timer.topic}`;
    }
  } else if (isViewingToday && pcActive) {
    subtitleText = pcTopic
      ? `Сейчас на ПК: ${pcTopic} · авто-запись реальной активности`
      : `Сейчас на ПК: ${pcApp} · авто-запись реальной активности`;
  } else if (isViewingToday && pcIdle) {
    subtitleText = 'ПК на паузе (AFK > 2 мин) — простой отброшен, лишнее не тикает';
  } else if (dayTopics.length > 0) {
    subtitleText = `Темы: ${dayTopics
      .slice(0, 3)
      .map((t) => t.label)
      .join(' · ')}`;
  } else if (!isViewingToday) {
    subtitleText =
      dayData && dayData.total_seconds > 0
        ? `ПК авто: ${formatDurationRu(dayData.pc_auto_seconds)} · Таймер/вручную: ${formatDurationRu(dayData.manual_seconds)}`
        : 'За этот день учёба не записана';
  }

  return (
    <View style={styles.card}>
      <View style={styles.topRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.eyebrow}>🐍 PYTHON · УМНЫЙ ТРЕКЕР</Text>
          <View style={styles.mainValueRow}>
            <Text style={styles.bigTime}>
              {timer && isViewingToday
                ? formatClockStopwatch(liveTimerSeconds)
                : formatDurationRu(displayDaySeconds)}
            </Text>
            <Pressable
              style={styles.goalPill}
              onPress={() => setGoalModalOpen(true)}
              hitSlop={6}
            >
              <Text style={styles.goalPillText}>цель {goalMin} мин</Text>
            </Pressable>
          </View>
        </View>

        {pcActive ? (
          <View style={styles.liveBadgePc}>
            <View style={styles.liveDot} />
            <Text style={styles.liveBadgeText} numberOfLines={1}>
              В потоке · {pcApp}
            </Text>
          </View>
        ) : pcIdle ? (
          <View style={styles.liveBadgeAfk}>
            <View style={[styles.liveDot, { backgroundColor: colors.gold }]} />
            <Text style={[styles.liveBadgeText, { color: colors.gold }]}>ПК · AFK</Text>
          </View>
        ) : timerRunning ? (
          <View style={styles.liveBadgeTimer}>
            <View style={[styles.liveDot, { backgroundColor: colors.gold }]} />
            <Text style={[styles.liveBadgeText, { color: colors.gold }]}>
              {plannedMin ? `Спринт ${plannedMin}м` : 'Таймер'}
            </Text>
          </View>
        ) : goalReached ? (
          <View style={styles.doneBadge}>
            <Ionicons name="checkmark-circle" size={14} color={colors.accent} />
            <Text style={styles.doneBadgeText}>Закрыто</Text>
          </View>
        ) : null}
      </View>

      {/* Smart Quality Pills: Focus Score, Deep Block, Level */}
      {(dayFocus != null || dayLongest >= 600 || level) ? (
        <View style={styles.metaPillsRow}>
          {dayFocus != null ? (
            <View style={styles.metaPill}>
              <Text style={[styles.metaPillText, { color: focusColor(dayFocus) }]}>
                🎯 Фокус {dayFocus}%
              </Text>
            </View>
          ) : null}
          {dayLongest >= 600 ? (
            <View style={styles.metaPill}>
              <Text style={styles.metaPillText}>⚡ Блок {formatDurationRu(dayLongest)}</Text>
            </View>
          ) : null}
          {level ? (
            <View style={styles.levelPill}>
              <Text style={styles.levelPillText} numberOfLines={1}>
                Lvl {level.level} · {level.title}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      <Text style={styles.subLine} numberOfLines={2}>
        {subtitleText}
      </Text>

      {/* Daily goal progress bar */}
      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            {
              width: `${goalPct}%`,
              backgroundColor: goalReached ? colors.accent : '#6bb9f0',
            },
          ]}
        />
      </View>

      {/* Sprint preset selector (when timer is idle on today) */}
      {!timer && isViewingToday ? (
        <View style={styles.sprintRow}>
          {SPRINT_PRESETS.map((p) => {
            const active = selectedSprint === p.minutes;
            return (
              <Pressable
                key={p.label}
                style={[styles.sprintChip, active && styles.sprintChipActive]}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setSelectedSprint(p.minutes);
                }}
              >
                <Text style={[styles.sprintChipText, active && styles.sprintChipTextActive]}>
                  {p.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {/* Controls */}
      <View style={styles.actionsRow}>
        {!timer ? (
          <>
            <Pressable
              style={[styles.primaryBtn, busy && { opacity: 0.6 }]}
              disabled={busy}
              onPress={() => void handleStartTimer()}
            >
              {busy ? (
                <ActivityIndicator size="small" color={colors.accentInk} />
              ) : (
                <Ionicons name="play" size={16} color={colors.accentInk} />
              )}
              <Text style={styles.primaryBtnText}>
                {selectedSprint ? `Спринт ${selectedSprint} мин` : 'Старт таймер'}
              </Text>
            </Pressable>
            <Pressable
              style={styles.secondaryBtn}
              disabled={busy}
              onPress={() => setManualModalOpen(true)}
            >
              <Ionicons name="add" size={17} color={colors.accent} />
              <Text style={styles.secondaryBtnText}>Вручную</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Pressable
              style={[styles.secondaryBtn, { flex: 1 }, busy && { opacity: 0.6 }]}
              disabled={busy}
              onPress={() => void handleTogglePause()}
            >
              <Ionicons name={timer.paused ? 'play' : 'pause'} size={16} color={colors.accent} />
              <Text style={styles.secondaryBtnText}>
                {timer.paused ? 'Продолжить' : 'Пауза'}
              </Text>
            </Pressable>
            <Pressable
              style={[styles.primaryBtn, { flex: 1 }, busy && { opacity: 0.6 }]}
              disabled={busy}
              onPress={handleStopTap}
            >
              <Ionicons name="stop" size={15} color={colors.accentInk} />
              <Text style={styles.primaryBtnText}>Сохранить</Text>
            </Pressable>
            <Pressable
              style={styles.discardBtn}
              disabled={busy}
              onPress={handleDiscardTimer}
              accessibilityLabel="Сбросить таймер"
            >
              <Ionicons name="close" size={18} color={colors.textMuted} />
            </Pressable>
          </>
        )}
      </View>

      {/* Footer stats */}
      <View style={styles.footerRow}>
        <Text style={styles.footerStat}>Неделя: {formatDurationRu(weekSec)}</Text>
        <Text style={styles.footerDot}>·</Text>
        <Text style={styles.footerStat}>Всего: {allTimeHrs} ч</Text>
        <Text style={styles.footerDot}>·</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
          <Ionicons name="flame" size={12} color={colors.gold} />
          <Text style={[styles.footerStat, { color: colors.gold }]}>{streak} дн.</Text>
        </View>
      </View>

      {/* Anti-Fake-Hours Reality Check Modal (if manual timer left running too long) */}
      <Modal
        visible={confirmLongModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setConfirmLongModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Честная проверка времени</Text>
              <Pressable onPress={() => setConfirmLongModalOpen(false)}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>
            <Text style={styles.subLine}>
              Ручной таймер крутился {formatDurationRu(liveTimerSeconds)}. Если сделал задачку и
              отошёл — выбери реальное время учёбы, чтобы не накрутить фейковые часы:
            </Text>
            <View style={styles.quickMinRow}>
              {[15, 30, 45, 60].map((m) => (
                <Pressable
                  key={m}
                  style={styles.quickMinChip}
                  onPress={() => void handleStopWithOverride(m)}
                >
                  <Text style={styles.quickMinText}>{m} мин</Text>
                </Pressable>
              ))}
            </View>
            <Pressable
              style={styles.secondaryBtn}
              onPress={() => void handleStopWithOverride(undefined)}
            >
              <Text style={styles.secondaryBtnText}>
                Я реально учил все {formatDurationRu(liveTimerSeconds)}
              </Text>
            </Pressable>
            <Pressable
              style={[styles.secondaryBtn, { borderColor: 'rgba(230,126,115,0.4)', backgroundColor: 'rgba(230,126,115,0.08)' }]}
              onPress={handleDiscardTimer}
            >
              <Text style={[styles.secondaryBtnText, { color: '#e67e73' }]}>
                Сбросить эту сессию
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Manual Time Modal */}
      <Modal
        visible={manualModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setManualModalOpen(false)}
      >
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Добавить время учёбы</Text>
              <Pressable onPress={() => setManualModalOpen(false)}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>

            <View style={styles.quickMinRow}>
              {[15, 30, 45, 60].map((m) => {
                const active = manualMinutes === String(m);
                return (
                  <Pressable
                    key={m}
                    style={[styles.quickMinChip, active && styles.quickMinChipActive]}
                    onPress={() => setManualMinutes(String(m))}
                  >
                    <Text style={[styles.quickMinText, active && styles.quickMinTextActive]}>
                      +{m} мин
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={styles.inputLabel}>Сколько минут занимался</Text>
            <TextInput
              style={styles.input}
              value={manualMinutes}
              onChangeText={setManualMinutes}
              keyboardType="numeric"
              placeholder="30"
              placeholderTextColor={colors.textMuted}
            />

            <Text style={styles.inputLabel}>Тема (необязательно)</Text>
            <TextInput
              style={styles.input}
              value={manualTopic}
              onChangeText={setManualTopic}
              placeholder="Например: Циклы и списки"
              placeholderTextColor={colors.textMuted}
            />

            <Pressable
              style={[styles.primaryBtn, { marginTop: 4 }, busy && { opacity: 0.6 }]}
              disabled={busy}
              onPress={() => void handleSaveManual()}
            >
              <Text style={styles.primaryBtnText}>Записать в FitPulse</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Daily Goal Modal */}
      <Modal
        visible={goalModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setGoalModalOpen(false)}
      >
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Дневная цель Python</Text>
              <Pressable onPress={() => setGoalModalOpen(false)}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>
            <Text style={styles.subLine}>
              При достижении цели привычка «Занятие прогой» отмечается сама.
            </Text>
            <TextInput
              style={styles.input}
              value={goalInput}
              onChangeText={setGoalInput}
              keyboardType="numeric"
              placeholder="30"
              placeholderTextColor={colors.textMuted}
            />
            <Pressable
              style={[styles.primaryBtn, busy && { opacity: 0.6 }]}
              disabled={busy}
              onPress={() => void handleSaveGoal()}
            >
              <Text style={styles.primaryBtnText}>Сохранить цель (мин)</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>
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
    gap: 10,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.1,
    color: colors.textSecondary,
    fontWeight: '700',
  },
  mainValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
    marginTop: 4,
    flexWrap: 'wrap',
  },
  bigTime: {
    fontSize: 26,
    fontWeight: '800',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  goalPill: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  goalPillText: { fontSize: 11, color: colors.textMuted, fontWeight: '600' },
  liveBadgePc: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.accentBg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.pill,
    paddingHorizontal: 9,
    paddingVertical: 5,
    maxWidth: 145,
  },
  liveBadgeAfk: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.goldBg,
    borderWidth: 1,
    borderColor: 'rgba(232,193,121,0.35)',
    borderRadius: radius.pill,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  liveBadgeTimer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.goldBg,
    borderWidth: 1,
    borderColor: 'rgba(232,193,121,0.35)',
    borderRadius: radius.pill,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.accent,
  },
  liveBadgeText: { fontSize: 11, fontWeight: '700', color: colors.accent },
  doneBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.accentBg,
    borderRadius: radius.pill,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  doneBadgeText: { fontSize: 11, fontWeight: '700', color: colors.accent },
  metaPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  metaPill: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  metaPillText: { fontSize: 11, fontWeight: '700', color: colors.textSecondary },
  levelPill: {
    backgroundColor: 'rgba(107, 185, 240, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(107, 185, 240, 0.35)',
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 3,
    maxWidth: '100%',
  },
  levelPillText: { fontSize: 11, fontWeight: '700', color: '#8ccdf7' },
  subLine: { fontSize: 12, color: colors.textMuted, lineHeight: 17 },
  progressTrack: {
    height: 6,
    borderRadius: 4,
    backgroundColor: colors.bg,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', borderRadius: 4 },
  sprintRow: {
    flexDirection: 'row',
    gap: 6,
  },
  sprintChip: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 6,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  sprintChipActive: {
    backgroundColor: 'rgba(107, 185, 240, 0.16)',
    borderColor: '#6bb9f0',
  },
  sprintChipText: { fontSize: 11, fontWeight: '600', color: colors.textMuted },
  sprintChipTextActive: { color: '#8ccdf7', fontWeight: '700' },
  actionsRow: { flexDirection: 'row', gap: 8, alignItems: 'center', marginTop: 2 },
  primaryBtn: {
    flex: 1.2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.accent,
    borderRadius: radius.md,
    paddingVertical: 11,
    paddingHorizontal: 12,
  },
  primaryBtnText: { fontSize: 13, fontWeight: '700', color: colors.accentInk },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: colors.accentBg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingVertical: 11,
    paddingHorizontal: 13,
  },
  secondaryBtnText: { fontSize: 13, fontWeight: '700', color: colors.accent },
  discardBtn: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 4,
    borderTopWidth: 1,
    borderColor: colors.borderSoft,
  },
  footerStat: { fontSize: 11, color: colors.textSecondary, fontWeight: '600' },
  footerDot: { fontSize: 11, color: colors.textMuted },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(6, 10, 8, 0.72)',
    justifyContent: 'flex-end',
    paddingHorizontal: 12,
    paddingBottom: 14,
  },
  modalCard: {
    backgroundColor: colors.surface,
    borderRadius: 26,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 18,
    gap: 10,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  modalTitle: { fontSize: 17, fontWeight: '700', color: colors.text },
  quickMinRow: { flexDirection: 'row', gap: 6 },
  quickMinChip: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  quickMinChipActive: {
    backgroundColor: colors.accentBg,
    borderColor: colors.accent,
  },
  quickMinText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  quickMinTextActive: { color: colors.accent, fontWeight: '700' },
  inputLabel: { fontSize: 11, color: colors.textMuted, fontWeight: '600' },
  input: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 15,
  },
});
