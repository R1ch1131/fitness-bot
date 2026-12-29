import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { colors, radius } from '../theme';
import { DAY_KEYS, type DayKey } from '../dateUtils';
import { StudyCard } from '../components/StudyCard';
import type { DashboardData, HabitItem, StudyResponse, WeeklyResponse } from '../types';

const HABIT_CATEGORIES = ['Спорт', 'Питание', 'Учеба / Код', 'Чтение', 'Режим'];

interface Props {
  data: DashboardData | null;
  weekly: WeeklyResponse | null;
  study: StudyResponse | null;
  dashboardLoading: boolean;
  dashboardError: string;
  habits: HabitItem[];
  selectedDay: DayKey;
  todayKey: DayKey;
  weekDates: Record<DayKey, string>;
  refreshing: boolean;
  onSelectDay: (day: DayKey) => void;
  onRefresh: () => void;
  onRetryDashboard: () => void;
  onToggleHabit: (habitId: string, dateStr: string) => void;
  onAddHabit: (title: string, category: string) => Promise<void>;
  onDeleteHabit: (habitId: string) => void;
  onStudyChanged: (next: StudyResponse, refreshHabits?: boolean) => void;
  onOpenWeekly: () => void;
}

export const DashboardScreen: React.FC<Props> = ({
  data,
  weekly,
  study,
  dashboardLoading,
  dashboardError,
  habits,
  selectedDay,
  todayKey,
  weekDates,
  refreshing,
  onSelectDay,
  onRefresh,
  onRetryDashboard,
  onToggleHabit,
  onAddHabit,
  onDeleteHabit,
  onStudyChanged,
  onOpenWeekly,
}) => {
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState('Спорт');
  const [saving, setSaving] = useState(false);

  const selectedDateStr = weekDates[selectedDay] || '';
  const totalHabits = habits.length;
  const completedToday = habits.filter((h) => !!h.history[selectedDateStr]).length;
  const todayPercent = totalHabits > 0 ? Math.round((completedToday / totalHabits) * 100) : 0;

  let totalOpportunities = 0;
  let totalDoneWeek = 0;
  Object.values(weekDates).forEach((dStr) => {
    habits.forEach((h) => {
      totalOpportunities += 1;
      if (h.history[dStr]) totalDoneWeek += 1;
    });
  });
  const weeklyPercent =
    totalOpportunities > 0 ? Math.round((totalDoneWeek / totalOpportunities) * 100) : 0;

  const isViewingToday = selectedDay === todayKey;
  const weeklyDay = weekly?.days?.find((d) => d.date === selectedDateStr) || null;

  const baseNutrition = data?.nutrition;
  const caloriesGoal = baseNutrition?.calories_goal || 2000;
  const proteinGoal = baseNutrition?.protein_goal || 160;

  // Use the selected day's YAZIO numbers from weekly.days (falling back to live /api/dashboard for today)
  const dayNutrition = (() => {
    if (!isViewingToday) {
      if (!weeklyDay) return null;
      return {
        calories: weeklyDay.calories,
        protein: weeklyDay.protein,
        fat: weeklyDay.fat,
        carbs: weeklyDay.carbs,
        isLogged: weeklyDay.is_logged,
        isFuture: weeklyDay.is_future,
      };
    }
    if (baseNutrition && (baseNutrition.calories > 0 || !weeklyDay?.is_logged)) {
      return {
        calories: baseNutrition.calories,
        protein: baseNutrition.protein,
        fat: baseNutrition.fat,
        carbs: baseNutrition.carbs,
        isLogged: baseNutrition.calories > 0 || baseNutrition.protein > 0,
        isFuture: false,
      };
    }
    if (weeklyDay) {
      return {
        calories: weeklyDay.calories,
        protein: weeklyDay.protein,
        fat: weeklyDay.fat,
        carbs: weeklyDay.carbs,
        isLogged: weeklyDay.is_logged,
        isFuture: weeklyDay.is_future,
      };
    }
    return null;
  })();

  const profile = data?.profile;
  const currentWeight =
    profile?.current_weight ?? weekly?.goal_forecast?.current_weight ?? null;
  const goalWeight = profile?.goal_weight ?? weekly?.goal_forecast?.goal_weight ?? 80;
  const workout = data?.workout;
  const calPct =
    dayNutrition && caloriesGoal > 0
      ? Math.min(100, Math.round((dayNutrition.calories / caloriesGoal) * 100))
      : 0;
  const protPct =
    dayNutrition && proteinGoal > 0
      ? Math.min(100, Math.round((dayNutrition.protein / proteinGoal) * 100))
      : 0;

  const handleToggle = (habitId: string, dateStr: string) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onToggleHabit(habitId, dateStr);
  };

  const handleDeletePrompt = (habit: HabitItem) => {
    Alert.alert('Удалить привычку?', `«${habit.title}» будет удалена вместе с историей.`, [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Удалить',
        style: 'destructive',
        onPress: () => onDeleteHabit(habit.id),
      },
    ]);
  };

  const handleCreateHabit = async () => {
    if (!newTitle.trim() || saving) return;
    setSaving(true);
    try {
      await onAddHabit(newTitle.trim(), newCategory);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setNewTitle('');
      setAddModalOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.accent}
        />
      }
    >
      {/* Week Strip */}
      <View style={styles.weekRow}>
        {DAY_KEYS.map((day) => {
          const dStr = weekDates[day] || '';
          const isSelected = day === selectedDay;
          const isToday = day === todayKey;
          const allDone =
            totalHabits > 0 && habits.every((h) => !!h.history[dStr]);
          return (
            <Pressable
              key={day}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                onSelectDay(day);
              }}
              style={[
                styles.dayChip,
                isSelected && styles.dayChipSelected,
                isToday && !isSelected && styles.dayChipToday,
              ]}
            >
              <Text style={[styles.dayLabel, isSelected && styles.dayLabelSelected]}>
                {day}
              </Text>
              <Text style={[styles.dayNum, isSelected && styles.dayLabelSelected]}>
                {dStr.slice(8)}
              </Text>
              <View
                style={[
                  styles.dayDot,
                  allDone && (isSelected ? styles.dayDotDoneSelected : styles.dayDotDone),
                ]}
              />
            </Pressable>
          );
        })}
      </View>

      {/* Quick YAZIO + Hevy Summary Card */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <View>
            <Text style={styles.eyebrow}>СВОДКА ДНЯ · YAZIO & HEVY</Text>
            <Text style={styles.cardTitle}>
              {selectedDay === todayKey ? 'Сегодня' : selectedDay} · {selectedDateStr.slice(8)}.{selectedDateStr.slice(5, 7)}
            </Text>
          </View>
          <Pressable onPress={onOpenWeekly} style={styles.linkChip}>
            <Text style={styles.linkChipText}>Неделя</Text>
            <Ionicons name="arrow-up-outline" size={14} color={colors.accent} style={{ transform: [{ rotate: '45deg' }] }} />
          </Pressable>
        </View>

        {dayNutrition ? (
          <View style={styles.metricsGrid}>
            <View style={styles.metricBox}>
              <Text style={styles.metricLabel}>Калории</Text>
              <Text style={styles.metricValue}>
                {dayNutrition.isFuture
                  ? '—'
                  : Math.round(dayNutrition.calories)}
                <Text style={styles.metricUnit}> / {Math.round(caloriesGoal)}</Text>
              </Text>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${calPct}%` }]} />
              </View>
            </View>

            <View style={styles.metricBox}>
              <Text style={styles.metricLabel}>Белок</Text>
              <Text style={styles.metricValue}>
                {dayNutrition.isFuture ? '—' : `${Math.round(dayNutrition.protein)} г`}
                <Text style={styles.metricUnit}> / {Math.round(proteinGoal)} г</Text>
              </Text>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${protPct}%`, backgroundColor: colors.gold }]} />
              </View>
            </View>

            <View style={styles.metricBox}>
              <Text style={styles.metricLabel}>Б / Ж / У</Text>
              <Text style={styles.metricSmall}>
                {dayNutrition.isFuture
                  ? 'День впереди'
                  : !dayNutrition.isLogged
                  ? 'Нет записей YAZIO'
                  : `${Math.round(dayNutrition.protein)} · ${Math.round(dayNutrition.fat)} · ${Math.round(dayNutrition.carbs)} г`}
              </Text>
            </View>

            <View style={styles.metricBox}>
              <Text style={styles.metricLabel}>Вес → {goalWeight} кг</Text>
              <Text style={styles.metricValue}>
                {currentWeight != null ? `${currentWeight.toFixed(1)}` : '—'}
                <Text style={styles.metricUnit}> кг</Text>
              </Text>
            </View>
          </View>
        ) : dashboardError ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{dashboardError}</Text>
            <Pressable style={styles.retryBtn} onPress={onRetryDashboard}>
              <Text style={styles.retryBtnText}>Повторить</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.loadingInline}>
            <ActivityIndicator color={colors.accent} size="small" />
            <Text style={styles.mutedText}>
              {dashboardLoading ? 'Загружаем данные YAZIO и Hevy…' : 'Нет данных за выбранный день'}
            </Text>
          </View>
        )}

        {(!isViewingToday && weeklyDay ? (
          <View style={styles.workoutBanner}>
            <Ionicons
              name={weeklyDay.workout_count > 0 ? 'checkmark-circle' : 'barbell-outline'}
              size={18}
              color={weeklyDay.workout_count > 0 ? colors.accent : colors.textMuted}
            />
            <Text style={styles.workoutBannerText} numberOfLines={2}>
              {weeklyDay.workout_count > 0
                ? `${weeklyDay.workout_titles.join(', ')} · ${Math.round(weeklyDay.tonnage_kg)} кг`
                : weeklyDay.is_future
                ? 'Тренировка ещё впереди'
                : 'В этот день тренировок в Hevy не было'}
            </Text>
          </View>
        ) : workout ? (
          <View style={styles.workoutBanner}>
            <Ionicons
              name={workout.today_completed ? 'checkmark-circle' : 'barbell-outline'}
              size={18}
              color={workout.today_completed ? colors.accent : colors.gold}
            />
            <Text style={styles.workoutBannerText} numberOfLines={2}>
              {workout.today_completed && workout.today_workout
                ? `Тренировка выполнена: ${workout.today_workout.title} · ${Math.round(workout.today_workout.total_tonnage_kg)} кг`
                : workout.next_routine
                ? `Следующая тренировка: ${workout.next_routine.routine_title}`
                : 'Тренировка сегодня ещё не записана в Hevy'}
            </Text>
          </View>
        ) : null)}
      </View>

      {/* Python Study Timer & Daily Progress Card */}
      <StudyCard
        study={study}
        selectedDateStr={selectedDateStr}
        isViewingToday={isViewingToday}
        onStudyChanged={onStudyChanged}
      />

      {/* Habits Section */}
      <View style={styles.sectionHeader}>
        <View style={{ flex: 1, marginRight: 10 }}>
          <Text style={styles.sectionTitle}>Мои привычки</Text>
          <Text style={styles.mutedText}>Отмечай сделанное — вся неделя перед тобой</Text>
        </View>
        <Pressable style={styles.addBtn} onPress={() => setAddModalOpen(true)}>
          <Ionicons name="add" size={18} color={colors.accentInk} />
          <Text style={styles.addBtnText}>Добавить</Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <View style={styles.habitsSummaryRow}>
          <View>
            <Text style={styles.eyebrow}>{selectedDay === todayKey ? 'СЕГОДНЯ' : selectedDay.toUpperCase()}</Text>
            <Text style={styles.bigNumber}>
              {completedToday}
              <Text style={styles.bigNumberMuted}> / {totalHabits}</Text>
            </Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={styles.eyebrow}>ЗА НЕДЕЛЮ</Text>
            <Text style={styles.weekStat}>
              {totalDoneWeek} / {totalOpportunities} · {weeklyPercent}%
            </Text>
          </View>
        </View>
        <View style={[styles.progressTrack, { marginBottom: 14 }]}>
          <View style={[styles.progressFill, { width: `${todayPercent}%` }]} />
        </View>

        {habits.length === 0 ? (
          <Text style={styles.mutedText}>Пока нет привычек. Нажми «Добавить» выше.</Text>
        ) : (
          <View style={{ gap: 12 }}>
            {habits.map((habit) => {
              const checkedSelected = !!habit.history[selectedDateStr];
              return (
                <View key={habit.id} style={styles.habitCard}>
                  <View style={styles.habitTopRow}>
                    <Pressable
                      onPress={() => handleToggle(habit.id, selectedDateStr)}
                      style={[
                        styles.checkBox,
                        checkedSelected && styles.checkBoxChecked,
                      ]}
                    >
                      <Ionicons
                        name="checkmark"
                        size={16}
                        color={checkedSelected ? colors.accentInk : colors.textMuted}
                      />
                    </Pressable>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.habitTitle}>{habit.title}</Text>
                      <View style={styles.habitMetaRow}>
                        <View style={styles.categoryTag}>
                          <Text style={styles.categoryTagText}>{habit.category}</Text>
                        </View>
                        <Text style={styles.habitPlanText}>
                          План: {habit.target_days || 7} дн./нед
                        </Text>
                      </View>
                    </View>
                    <Pressable
                      onPress={() => handleDeletePrompt(habit)}
                      hitSlop={10}
                      style={{ padding: 4 }}
                    >
                      <Ionicons name="trash-outline" size={16} color={colors.textMuted} />
                    </Pressable>
                  </View>

                  {/* 7-day grid */}
                  <View style={styles.habitDaysGrid}>
                    {DAY_KEYS.map((d) => {
                      const dStr = weekDates[d];
                      const isChecked = !!habit.history[dStr];
                      const isSel = d === selectedDay;
                      const isTod = d === todayKey;
                      return (
                        <Pressable
                          key={d}
                          onPress={() => handleToggle(habit.id, dStr)}
                          style={[
                            styles.habitDayBtn,
                            isChecked && isSel && styles.habitDayCheckedSel,
                            isChecked && !isSel && styles.habitDayChecked,
                            !isChecked && isSel && styles.habitDayUncheckedSel,
                            isTod && !isSel && styles.habitDayTodayRing,
                          ]}
                        >
                          <Text
                            style={[
                              styles.habitDayLabel,
                              isChecked && isSel && { color: colors.accentInk },
                              isChecked && !isSel && { color: colors.gold },
                            ]}
                          >
                            {d}
                          </Text>
                          <Text
                            style={[
                              styles.habitDayMark,
                              isChecked && isSel && { color: colors.accentInk },
                              isChecked && !isSel && { color: colors.gold },
                            ]}
                          >
                            {isChecked ? '✓' : '·'}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <View style={styles.streakRow}>
                    <View style={styles.streakPill}>
                      <Ionicons name="flame" size={13} color={colors.gold} />
                      <Text style={styles.streakText}>
                        {habit.current_streak > 0
                          ? `${habit.current_streak} дн.`
                          : '0 дн. (старт)'}
                      </Text>
                    </View>
                    <Text style={styles.mutedSmall}>
                      Рекорд: {habit.record_streak || 0} дн.
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>

      {/* Add Habit Modal */}
      <Modal
        visible={addModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setAddModalOpen(false)}
      >
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Новая привычка</Text>
              <Pressable onPress={() => setAddModalOpen(false)}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>
            <TextInput
              style={styles.input}
              placeholder="Например: Растяжка 15 мин"
              placeholderTextColor={colors.textMuted}
              value={newTitle}
              onChangeText={setNewTitle}
              autoFocus
            />
            <View style={styles.categoryChipsRow}>
              {HABIT_CATEGORIES.map((cat) => {
                const active = cat === newCategory;
                return (
                  <Pressable
                    key={cat}
                    onPress={() => setNewCategory(cat)}
                    style={[styles.catChip, active && styles.catChipActive]}
                  >
                    <Text style={[styles.catChipText, active && styles.catChipTextActive]}>
                      {cat}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Pressable
              style={[styles.primaryBtn, (!newTitle.trim() || saving) && { opacity: 0.5 }]}
              disabled={!newTitle.trim() || saving}
              onPress={handleCreateHabit}
            >
              <Text style={styles.primaryBtnText}>
                {saving ? 'Сохраняем…' : 'Добавить привычку'}
              </Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 14, paddingBottom: 110, gap: 14 },
  weekRow: {
    flexDirection: 'row',
    gap: 6,
    justifyContent: 'space-between',
  },
  dayChip: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  dayChipSelected: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  dayChipToday: {
    borderColor: colors.accent,
  },
  dayLabel: { fontSize: 11, color: colors.textMuted, fontWeight: '600' },
  dayNum: { fontSize: 13, color: colors.text, fontWeight: '700', marginTop: 2 },
  dayLabelSelected: { color: colors.accentInk },
  dayDot: { width: 4, height: 4, borderRadius: 2, marginTop: 4, backgroundColor: 'transparent' },
  dayDotDone: { backgroundColor: colors.accent },
  dayDotDoneSelected: { backgroundColor: colors.accentInk },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.2,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  cardTitle: { fontSize: 17, fontWeight: '700', color: colors.text, marginTop: 2 },
  linkChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.accentBg,
  },
  linkChipText: { fontSize: 12, color: colors.accent, fontWeight: '600' },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  metricBox: {
    width: '48.5%',
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    padding: 11,
  },
  metricLabel: { fontSize: 11, color: colors.textSecondary },
  metricValue: { fontSize: 18, fontWeight: '700', color: colors.text, marginTop: 4 },
  metricUnit: { fontSize: 12, fontWeight: '500', color: colors.textMuted },
  metricSmall: { fontSize: 14, fontWeight: '600', color: colors.text, marginTop: 6 },
  progressTrack: {
    height: 5,
    borderRadius: 4,
    backgroundColor: colors.borderSoft,
    marginTop: 8,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
    backgroundColor: colors.accent,
  },
  workoutBanner: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surfaceMuted,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    padding: 10,
  },
  workoutBannerText: { flex: 1, fontSize: 12, color: colors.textSecondary },
  loadingInline: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
  errorBox: { gap: 8, paddingVertical: 8 },
  errorText: { fontSize: 12, color: colors.danger },
  retryBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.sm,
    backgroundColor: colors.accentBg,
  },
  retryBtnText: { fontSize: 12, fontWeight: '700', color: colors.accent },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
  },
  sectionTitle: { fontSize: 21, fontWeight: '700', color: colors.text },
  mutedText: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  mutedSmall: { fontSize: 11, color: colors.textMuted },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.accent,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.md,
  },
  addBtnText: { fontSize: 12, fontWeight: '700', color: colors.accentInk },
  habitsSummaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
  },
  bigNumber: { fontSize: 24, fontWeight: '700', color: colors.text, marginTop: 2 },
  bigNumberMuted: { fontSize: 14, color: colors.textSecondary, fontWeight: '500' },
  weekStat: { fontSize: 14, fontWeight: '700', color: colors.accent, marginTop: 4 },
  habitCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 10,
  },
  habitTopRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  checkBox: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: colors.borderSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkBoxChecked: { backgroundColor: colors.accent },
  habitTitle: { fontSize: 14, fontWeight: '700', color: colors.text },
  habitMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 3 },
  categoryTag: {
    backgroundColor: colors.border,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  categoryTagText: { fontSize: 10, color: colors.text, fontWeight: '600' },
  habitPlanText: { fontSize: 11, color: colors.textMuted },
  habitDaysGrid: { flexDirection: 'row', gap: 5 },
  habitDayBtn: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
  },
  habitDayCheckedSel: { backgroundColor: colors.accent },
  habitDayChecked: { backgroundColor: '#3c3027', borderColor: 'rgba(215, 173, 118, 0.35)' },
  habitDayUncheckedSel: { backgroundColor: colors.accentBg, borderColor: 'rgba(121, 197, 166, 0.4)' },
  habitDayTodayRing: { borderColor: 'rgba(121, 197, 166, 0.5)' },
  habitDayLabel: { fontSize: 10, color: colors.textMuted, fontWeight: '600' },
  habitDayMark: { fontSize: 12, color: colors.textMuted, fontWeight: '700' },
  streakRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  streakPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.goldBg,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 10,
  },
  streakText: { fontSize: 11, fontWeight: '700', color: colors.gold },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    justifyContent: 'flex-end',
  },
  modalCard: {
    backgroundColor: colors.surface,
    borderRadius: 26,
    borderWidth: 1,
    borderColor: colors.border,
    marginHorizontal: 10,
    marginBottom: 12,
    padding: 20,
    gap: 14,
  },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  modalTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  input: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: colors.text,
    fontSize: 15,
  },
  categoryChipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  catChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  catChipActive: { backgroundColor: colors.accentBg, borderColor: colors.accent },
  catChipText: { fontSize: 12, color: colors.textSecondary },
  catChipTextActive: { color: colors.accent, fontWeight: '700' },
  primaryBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.md,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryBtnText: { fontSize: 15, fontWeight: '700', color: colors.accentInk },
});
