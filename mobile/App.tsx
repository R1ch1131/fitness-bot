import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';

import { api } from './src/api';
import { getGMT6Info, type DayKey } from './src/dateUtils';
import { syncLocalNotifications } from './src/notifications';
import {
  getLocalReminders,
  getLocalSchedule,
  readJson,
  writeJson,
} from './src/storage';
import { colors, radius } from './src/theme';
import type {
  BookItem,
  BooksResponse,
  DashboardData,
  HabitItem,
  StudyResponse,
  WeeklyResponse,
} from './src/types';

import { DashboardScreen } from './src/screens/DashboardScreen';
import { MediaScreen } from './src/screens/MediaScreen';
import { LibraryScreen } from './src/screens/LibraryScreen';
import { WeeklyScreen } from './src/screens/WeeklyScreen';
import { NotificationsScreen } from './src/screens/NotificationsScreen';
import { CoachChatScreen } from './src/screens/CoachChatScreen';

type TabId = 'dashboard' | 'media' | 'library' | 'chat' | 'weekly';

const TABS: { id: TabId; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { id: 'dashboard', label: 'Обзор', icon: 'grid-outline' },
  { id: 'media', label: 'Досуг', icon: 'game-controller-outline' },
  { id: 'library', label: 'Книги', icon: 'book-outline' },
  { id: 'chat', label: 'Тренер', icon: 'chatbubble-ellipses-outline' },
  { id: 'weekly', label: 'Неделя', icon: 'calendar-outline' },
];

function FitPulseApp() {
  const insets = useSafeAreaInsets();
  const initialDate = getGMT6Info();
  const [tab, setTab] = useState<TabId>('dashboard');
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    const showEv = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEv = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const s1 = Keyboard.addListener(showEv, () => setKeyboardOpen(true));
    const s2 = Keyboard.addListener(hideEv, () => setKeyboardOpen(false));
    return () => {
      s1.remove();
      s2.remove();
    };
  }, []);

  const [todayKey] = useState<DayKey>(initialDate.dayKey);
  const [selectedDay, setSelectedDay] = useState<DayKey>(initialDate.dayKey);
  const [weekDates] = useState(initialDate.weekDates);
  const [currentWeekStart] = useState(initialDate.weekStart);

  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [habits, setHabits] = useState<HabitItem[]>([]);
  const [books, setBooks] = useState<BooksResponse | null>(null);
  const [weekly, setWeekly] = useState<WeeklyResponse | null>(null);
  const [study, setStudy] = useState<StudyResponse | null>(null);
  const [weeklyStudy, setWeeklyStudy] = useState<StudyResponse | null>(null);
  const [selectedWeek, setSelectedWeek] = useState(initialDate.weekStart);

  const [refreshingDashboard, setRefreshingDashboard] = useState(false);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashboardError, setDashboardError] = useState('');
  const [refreshingBooks, setRefreshingBooks] = useState(false);
  const [weeklyLoading, setWeeklyLoading] = useState(false);
  const [weeklyError, setWeeklyError] = useState('');
  const [syncingAll, setSyncingAll] = useState(false);
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);

  const loadHabits = useCallback(async () => {
    try {
      const habitsRes = await api.getHabits();
      setHabits(habitsRes.habits || []);
      setServerOnline(true);
      await writeJson('habits', habitsRes.habits || []);
    } catch {
      // Keep cached habits
    }
  }, []);

  const loadDashboard = useCallback(async () => {
    setDashboardLoading(true);
    setDashboardError('');
    try {
      const dashRes = await api.getDashboard();
      setDashboard(dashRes);
      setServerOnline(true);
      await writeJson('dashboard', dashRes);
      // Dashboard runs Hevy/YAZIO auto-sync for habits — refresh habits right after
      void loadHabits();
    } catch (e: any) {
      setDashboardError(e?.message || 'Не удалось загрузить сводку YAZIO и Hevy.');
    } finally {
      setDashboardLoading(false);
    }
  }, [loadHabits]);

  const loadStudy = useCallback(async (weekStart?: string) => {
    try {
      const res = await api.getStudy(weekStart);
      if (!weekStart || weekStart === currentWeekStart) {
        setStudy(res);
        await writeJson('study', res);
      }
      if (weekStart) {
        setWeeklyStudy(res);
      } else if (selectedWeek === currentWeekStart) {
        setWeeklyStudy(res);
      }
    } catch {
      // Keep cached study state
    }
  }, [currentWeekStart, selectedWeek]);

  const refreshHome = useCallback(async () => {
    setRefreshingDashboard(true);
    try {
      await Promise.allSettled([loadHabits(), loadDashboard(), loadStudy(currentWeekStart)]);
    } finally {
      setRefreshingDashboard(false);
    }
  }, [loadHabits, loadDashboard, loadStudy, currentWeekStart]);

  const loadBooks = useCallback(async () => {
    setRefreshingBooks(true);
    try {
      const res = await api.getBooks();
      setBooks(res);
      setServerOnline(true);
      await writeJson('books', res);
    } catch {
      // Keep cached books
    } finally {
      setRefreshingBooks(false);
    }
  }, []);

  const loadWeekly = useCallback(async (weekStart: string) => {
    setWeeklyLoading(true);
    setWeeklyError('');
    try {
      const res = await api.getWeekly(weekStart);
      setWeekly(res);
      setServerOnline(true);
      await writeJson('weekly', res);
    } catch (e: any) {
      setWeeklyError(e?.message || 'Не удалось загрузить недельную сводку.');
    } finally {
      setWeeklyLoading(false);
    }
  }, []);

  // Initial hydration from local cache + live fetch + iOS local notification sync
  useEffect(() => {
    void (async () => {
      const [cachedDash, cachedHabits, cachedBooks, cachedWeekly, cachedStudy] = await Promise.all([
        readJson<DashboardData | null>('dashboard', null),
        readJson<HabitItem[]>('habits', []),
        readJson<BooksResponse | null>('books', null),
        readJson<WeeklyResponse | null>('weekly', null),
        readJson<StudyResponse | null>('study', null),
      ]);
      if (cachedDash) setDashboard(cachedDash);
      if (cachedHabits.length) setHabits(cachedHabits);
      if (cachedBooks) setBooks(cachedBooks);
      if (cachedWeekly) setWeekly(cachedWeekly);
      if (cachedStudy) {
        setStudy(cachedStudy);
        setWeeklyStudy(cachedStudy);
      }

      // Re-apply local iOS schedule silently if permission was already granted
      try {
        const [sched, rems] = await Promise.all([getLocalSchedule(), getLocalReminders()]);
        await syncLocalNotifications(sched, rems);
      } catch {
        // Non-fatal
      }

      // Fast endpoints load independently so habits & books appear immediately
      void api.checkHealth().then(() => setServerOnline(true)).catch(() => setServerOnline(false));
      void loadHabits();
      void loadStudy(initialDate.weekStart);
      void loadBooks();
      void loadDashboard();
      void loadWeekly(initialDate.weekStart);
    })();
  }, []);

  const handleSelectDay = (day: DayKey) => {
    setSelectedDay(day);
  };

  const handleToggleHabit = async (habitId: string, dateStr: string) => {
    // Optimistic UI update
    setHabits((prev) =>
      prev.map((h) =>
        h.id === habitId
          ? { ...h, history: { ...h.history, [dateStr]: !h.history[dateStr] } }
          : h
      )
    );
    try {
      const res = await api.toggleHabit(habitId, dateStr);
      if (Array.isArray(res.habits)) {
        setHabits(res.habits);
        await writeJson('habits', res.habits);
      }
    } catch (e: any) {
      Alert.alert('Ошибка', e?.message || 'Не удалось сохранить отметку привычки.');
      void loadHabits();
    }
  };

  const handleAddHabit = async (title: string, category: string) => {
    const res = await api.addHabit(title, category);
    if (Array.isArray(res.habits)) {
      setHabits(res.habits);
      await writeJson('habits', res.habits);
    }
  };

  const handleDeleteHabit = async (habitId: string) => {
    try {
      const res = await api.deleteHabit(habitId);
      if (Array.isArray(res.habits)) {
        setHabits(res.habits);
        await writeJson('habits', res.habits);
      }
    } catch (e: any) {
      Alert.alert('Ошибка', e?.message || 'Не удалось удалить привычку.');
    }
  };

  const handleForceSync = async () => {
    if (syncingAll) return;
    setSyncingAll(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      await api.syncIntegrations();
      await Promise.allSettled([
        loadHabits(),
        loadDashboard(),
        loadBooks(),
        loadWeekly(selectedWeek),
        loadStudy(selectedWeek),
      ]);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (e: any) {
      Alert.alert('Синхронизация', e?.message || 'Сервер ещё просыпается. Повтори через пару секунд.');
    } finally {
      setSyncingAll(false);
    }
  };

  const handleAddBook = async (payload: Parameters<typeof api.addBook>[0]) => {
    const res = await api.addBook(payload);
    setBooks(res);
    await writeJson('books', res);
  };

  const handleUpdateBook = async (id: string, updates: Partial<BookItem>) => {
    const res = await api.updateBook(id, updates);
    setBooks(res);
    await writeJson('books', res);
  };

  const handleRecordBookProgress = async (id: string, pages: number) => {
    const res = await api.recordBookProgress(id, pages);
    setBooks(res);
    await writeJson('books', res);
    // Refresh habits too since reading >= 10 pages marks the reading habit
    void loadHabits();
  };

  const handleDeleteBook = async (id: string) => {
    const res = await api.deleteBook(id);
    setBooks(res);
    await writeJson('books', res);
  };

  const renderBody = () => {
    if (notificationsOpen) {
      return (
        <NotificationsScreen
          onClose={() => setNotificationsOpen(false)}
          onServerUrlChanged={() => {
            void loadHabits();
            void loadDashboard();
            void loadBooks();
            void loadWeekly(selectedWeek);
            void loadStudy(selectedWeek);
          }}
        />
      );
    }

    switch (tab) {
      case 'dashboard':
        return (
          <DashboardScreen
            data={dashboard}
            weekly={weekly}
            study={study}
            dashboardLoading={dashboardLoading}
            dashboardError={dashboardError}
            habits={habits}
            selectedDay={selectedDay}
            todayKey={todayKey}
            weekDates={weekDates}
            refreshing={refreshingDashboard}
            onSelectDay={handleSelectDay}
            onRefresh={() => {
              void refreshHome();
              void loadWeekly(currentWeekStart);
            }}
            onRetryDashboard={() => {
              void loadDashboard();
              void loadWeekly(currentWeekStart);
            }}
            onToggleHabit={(id, d) => void handleToggleHabit(id, d)}
            onAddHabit={handleAddHabit}
            onDeleteHabit={(id) => void handleDeleteHabit(id)}
            onStudyChanged={(next, shouldRefreshHabits) => {
              setStudy(next);
              if (selectedWeek === currentWeekStart) setWeeklyStudy(next);
              void writeJson('study', next);
              if (shouldRefreshHabits) void loadHabits();
            }}
            onOpenWeekly={() => setTab('weekly')}
          />
        );
      case 'media':
        return <MediaScreen />;
      case 'library':
        return (
          <LibraryScreen
            data={books}
            refreshing={refreshingBooks}
            onRefresh={() => void loadBooks()}
            onAddBook={handleAddBook}
            onUpdateBook={handleUpdateBook}
            onRecordProgress={handleRecordBookProgress}
            onDeleteBook={handleDeleteBook}
          />
        );
      case 'chat':
        return <CoachChatScreen />;
      case 'weekly':
        return (
          <WeeklyScreen
            data={weekly}
            study={weeklyStudy || study}
            selectedWeek={selectedWeek}
            currentWeekStart={currentWeekStart}
            loading={weeklyLoading}
            error={weeklyError}
            onSelectWeek={(w) => {
              setSelectedWeek(w);
              void loadWeekly(w);
              void loadStudy(w);
            }}
            onRefresh={() => {
              void loadWeekly(selectedWeek);
              void loadStudy(selectedWeek);
            }}
            onStudyChanged={(next) => {
              setWeeklyStudy(next);
              if (selectedWeek === currentWeekStart) {
                setStudy(next);
                void writeJson('study', next);
              }
            }}
          />
        );
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <StatusBar style="light" />

      {/* Top Header */}
      {!notificationsOpen && (
        <View style={styles.header}>
          <View style={styles.brandRow}>
            <View style={styles.brandBadge}>
              <Ionicons name="flash" size={18} color={colors.accentInk} />
            </View>
            <View>
              <Text style={styles.brandName}>FitPulse</Text>
              <View style={styles.statusRow}>
                <View
                  style={[
                    styles.statusDot,
                    {
                      backgroundColor:
                        serverOnline === true
                          ? colors.accent
                          : serverOnline === false
                          ? colors.gold
                          : colors.textMuted,
                    },
                  ]}
                />
                <Text style={styles.brandSub}>
                  {serverOnline === false
                    ? 'Кэш · ждём Render'
                    : `${initialDate.weekdayLong} · ${initialDate.dateFormatted}`}
                </Text>
              </View>
            </View>
          </View>

          <View style={styles.headerActions}>
            <Pressable
              style={styles.iconBtn}
              onPress={handleForceSync}
              disabled={syncingAll}
              accessibilityLabel="Синхронизировать данные"
            >
              {syncingAll ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Ionicons name="refresh-outline" size={19} color={colors.textSecondary} />
              )}
            </Pressable>
            <Pressable
              style={styles.iconBtn}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setNotificationsOpen(true);
              }}
              accessibilityLabel="Уведомления и настройки"
            >
              <Ionicons name="notifications-outline" size={19} color={colors.accent} />
            </Pressable>
          </View>
        </View>
      )}

      {/* Main Content */}
      <View style={styles.body}>{renderBody()}</View>

      {/* Floating Bottom Navigation (hide while typing in chat so it never overlaps input) */}
      {!notificationsOpen && !(tab === 'chat' && keyboardOpen) && (
        <View
          style={[
            styles.navWrapper,
            { paddingBottom: Math.max(10, insets.bottom - 16) },
          ]}
          pointerEvents="box-none"
        >
          <View style={styles.navBar}>
            {TABS.map((item) => {
              const active = tab === item.id;
              return (
                <Pressable
                  key={item.id}
                  style={[styles.navItem, active && styles.navItemActive]}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    setTab(item.id);
                  }}
                >
                  <Ionicons
                    name={item.icon}
                    size={20}
                    color={active ? colors.accent : colors.textMuted}
                  />
                  <Text
                    style={[styles.navLabel, active && styles.navLabelActive]}
                    numberOfLines={1}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <FitPulseApp />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderColor: colors.borderSoft,
    backgroundColor: colors.bg,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandBadge: {
    width: 34,
    height: 34,
    borderRadius: 12,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandName: { fontSize: 18, fontWeight: '800', color: colors.text, letterSpacing: -0.3 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  brandSub: { fontSize: 11, color: colors.textMuted },
  headerActions: { flexDirection: 'row', gap: 8 },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1 },
  navWrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 12,
    paddingBottom: 6,
  },
  navBar: {
    flexDirection: 'row',
    backgroundColor: 'rgba(25, 38, 31, 0.96)',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 5,
    gap: 4,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
  },
  navItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 16,
    gap: 3,
  },
  navItemActive: {
    backgroundColor: colors.accentBg,
  },
  navLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: colors.textMuted,
  },
  navLabelActive: {
    color: colors.accent,
    fontWeight: '700',
  },
});
