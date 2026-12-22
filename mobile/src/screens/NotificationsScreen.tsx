import React, { useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { api } from '../api';
import { DAY_KEYS } from '../dateUtils';
import {
  countScheduledLocalNotifications,
  ensureNotificationPermissions,
  getPermissionGranted,
  scheduleTestLocalNotification,
  syncLocalNotifications,
} from '../notifications';
import {
  DEFAULT_LOCAL_SCHEDULE,
  getApiBaseUrl,
  getHealthKey,
  getLocalReminders,
  getLocalSchedule,
  saveLocalReminders,
  saveLocalSchedule,
  setApiBaseUrl,
  setHealthKey,
} from '../storage';
import { colors, radius } from '../theme';
import type {
  LocalBuiltInSchedule,
  ReminderDraft,
  ReminderItem,
  ServerNotificationSettings,
} from '../types';

interface Props {
  onClose: () => void;
  onServerUrlChanged: () => void;
}

const EMPTY_REMINDER: ReminderDraft = {
  title: '',
  body: '',
  time: '09:00',
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  enabled: true,
};

export const NotificationsScreen: React.FC<Props> = ({ onClose, onServerUrlChanged }) => {
  const [granted, setGranted] = useState(false);
  const [scheduledCount, setScheduledCount] = useState(0);
  const [builtIn, setBuiltIn] = useState<LocalBuiltInSchedule>(DEFAULT_LOCAL_SCHEDULE);
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [serverSettings, setServerSettings] = useState<ServerNotificationSettings | null>(null);
  const [serverUrl, setServerUrl] = useState('');
  const [apiToken, setApiToken] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);

  // Reminder modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ReminderDraft>(EMPTY_REMINDER);

  const applyLocalSchedule = async (
    nextBuiltIn: LocalBuiltInSchedule,
    nextReminders: ReminderItem[]
  ) => {
    const res = await syncLocalNotifications(nextBuiltIn, nextReminders);
    setGranted(res.granted);
    setScheduledCount(res.scheduledCount);
  };

  useEffect(() => {
    void (async () => {
      const [perm, localSched, localRems, url, token, count] = await Promise.all([
        getPermissionGranted(),
        getLocalSchedule(),
        getLocalReminders(),
        getApiBaseUrl(),
        getHealthKey(),
        countScheduledLocalNotifications(),
      ]);
      setGranted(perm);
      setBuiltIn(localSched);
      setReminders(localRems);
      setServerUrl(url);
      setApiToken(token);
      setScheduledCount(count);

      // Sync custom reminders & server settings from Render when online
      try {
        const [remRes, setRes] = await Promise.all([
          api.getReminders(),
          api.getServerNotificationSettings(),
        ]);
        if (Array.isArray(remRes.reminders)) {
          setReminders(remRes.reminders);
          await saveLocalReminders(remRes.reminders);
          if (perm) await applyLocalSchedule(localSched, remRes.reminders);
        }
        if (setRes.settings) setServerSettings(setRes.settings);
      } catch {
        // Offline or Render waking up — local notifications still work 100%
      }
    })();
  }, []);

  const handleEnablePermissions = async () => {
    const ok = await ensureNotificationPermissions();
    setGranted(ok);
    if (!ok) {
      Alert.alert(
        'Разрешение не выдано',
        'Открой Настройки iPhone → Уведомления → FitPulse и включи допуск уведомлений.'
      );
      return;
    }
    await applyLocalSchedule(builtIn, reminders);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setStatusMsg('Нативные уведомления iOS включены и запланированы!');
  };

  const handleTest = async () => {
    const ok = await scheduleTestLocalNotification(5);
    if (!ok) {
      Alert.alert('Нет разрешения', 'Сначала разреши уведомления для FitPulse.');
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    setStatusMsg('Тестовое iOS-уведомление придёт ровно через 5 секунд (можешь свернуть приложение).');
  };

  const updateBuiltIn = async (patch: Partial<LocalBuiltInSchedule>) => {
    const next = { ...builtIn, ...patch };
    setBuiltIn(next);
    await saveLocalSchedule(next);
    if (granted) await applyLocalSchedule(next, reminders);
  };

  const handleDisableServerDuplicates = async () => {
    if (!serverSettings || busy) return;
    setBusy(true);
    try {
      const updated: ServerNotificationSettings = {
        ...serverSettings,
        gym: { ...serverSettings.gym, enabled: false },
        laundry: { ...serverSettings.laundry, enabled: false },
        checkin: { ...serverSettings.checkin, enabled: true },
        nutrition: { ...serverSettings.nutrition, enabled: true },
        weekly: { ...serverSettings.weekly, enabled: true },
      };
      const res = await api.saveServerNotificationSettings(updated);
      setServerSettings(res.settings);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setStatusMsg('Готово! Вещи/стирка теперь только на iPhone, а Hevy и отчёты — в Telegram.');
    } catch (e: any) {
      Alert.alert('Ошибка сервера', e?.message || 'Не удалось обновить настройки на сервере.');
    } finally {
      setBusy(false);
    }
  };

  const openAddReminder = () => {
    setEditingId(null);
    setDraft({ ...EMPTY_REMINDER, weekdays: [0, 1, 2, 3, 4, 5, 6] });
    setModalOpen(true);
  };

  const openEditReminder = (item: ReminderItem) => {
    setEditingId(item.id);
    setDraft({
      title: item.title,
      body: item.body,
      time: item.time,
      weekdays: [...item.weekdays],
      enabled: item.enabled,
    });
    setModalOpen(true);
  };

  const handleSaveReminder = async () => {
    if (!draft.title.trim() || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(draft.time) || !draft.weekdays.length) {
      Alert.alert('Проверь поля', 'Укажи название, время в формате ЧЧ:ММ и хотя бы один день.');
      return;
    }
    setBusy(true);
    try {
      let nextList: ReminderItem[];
      try {
        const res = editingId
          ? await api.updateReminder(editingId, draft)
          : await api.createReminder(draft);
        nextList = res.reminders;
      } catch {
        // Fallback to local-only save if offline
        if (editingId) {
          nextList = reminders.map((r) => (r.id === editingId ? { ...r, ...draft } : r));
        } else {
          nextList = [...reminders, { ...draft, id: `local-${Date.now()}` }];
        }
      }
      setReminders(nextList);
      await saveLocalReminders(nextList);
      await applyLocalSchedule(builtIn, nextList);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setModalOpen(false);
      setStatusMsg('Напоминание сохранено и запланировано прямо в iOS.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleReminder = async (item: ReminderItem) => {
    const toggled: ReminderDraft = {
      title: item.title,
      body: item.body,
      time: item.time,
      weekdays: item.weekdays,
      enabled: !item.enabled,
    };
    let nextList = reminders.map((r) => (r.id === item.id ? { ...r, enabled: !r.enabled } : r));
    setReminders(nextList);
    try {
      const res = await api.updateReminder(item.id, toggled);
      nextList = res.reminders;
      setReminders(nextList);
    } catch {
      // Keep local update
    }
    await saveLocalReminders(nextList);
    await applyLocalSchedule(builtIn, nextList);
  };

  const handleDeleteReminder = (item: ReminderItem) => {
    Alert.alert('Удалить напоминание?', `«${item.title}» будет удалено.`, [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Удалить',
        style: 'destructive',
        onPress: async () => {
          let nextList = reminders.filter((r) => r.id !== item.id);
          try {
            const res = await api.deleteReminder(item.id);
            nextList = res.reminders;
          } catch {
            // Keep local deletion
          }
          setReminders(nextList);
          await saveLocalReminders(nextList);
          await applyLocalSchedule(builtIn, nextList);
        },
      },
    ]);
  };

  const handleSaveServerUrl = async () => {
    const saved = await setApiBaseUrl(serverUrl);
    await setHealthKey(apiToken);
    setServerUrl(saved);
    onServerUrlChanged();
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setStatusMsg(`Подключение сохранено: ${saved}`);
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={60}
    >
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets
      >
      <View style={styles.topBar}>
        <Pressable style={styles.backBtn} onPress={onClose}>
          <Ionicons name="arrow-back" size={18} color={colors.accent} />
          <Text style={styles.backText}>Назад</Text>
        </Pressable>
        <Text style={styles.pageTitle}>Уведомления и сервер</Text>
        <View style={{ width: 56 }} />
      </View>

      {!!statusMsg && (
        <View style={styles.statusBanner}>
          <Ionicons name="checkmark-circle" size={16} color={colors.accent} />
          <Text style={styles.statusBannerText}>{statusMsg}</Text>
        </View>
      )}

      {/* Native iOS Status */}
      <View style={styles.card}>
        <Text style={styles.eyebrow}>НАТИВНЫЕ УВЕДОМЛЕНИЯ IPHONE (БЕЗ ЗАДЕРЖЕК)</Text>
        <Text style={styles.cardTitle}>
          {granted ? `Подключены · активных триггеров: ${scheduledCount}` : 'Уведомления выключены'}
        </Text>
        <Text style={styles.mutedText}>
          Расписание хранится прямо в системе iOS — срабатывает секунда в секунду, даже без интернета и без пробуждения Render.
        </Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Pressable style={[styles.primaryBtn, { flex: 1 }]} onPress={handleEnablePermissions}>
            <Text style={styles.primaryBtnText}>
              {granted ? 'Пересинхронизировать' : 'Включить на iPhone'}
            </Text>
          </Pressable>
          <Pressable style={styles.secondaryBtn} onPress={handleTest}>
            <Text style={styles.secondaryBtnText}>Тест 5с</Text>
          </Pressable>
        </View>
      </View>

      {/* Built-in local schedule */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Базовое расписание на iPhone</Text>

        <View style={styles.settingRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.settingTitle}>Сменные вещи в зал</Text>
            <Text style={styles.mutedSmall}>Пн–Пт · локально в iOS</Text>
          </View>
          <TextInput
            style={styles.timeInput}
            value={builtIn.gymTime}
            onChangeText={(val) => void updateBuiltIn({ gymTime: val })}
            maxLength={5}
            keyboardType="numbers-and-punctuation"
          />
          <Switch
            value={builtIn.gymEnabled}
            onValueChange={(v) => void updateBuiltIn({ gymEnabled: v })}
            trackColor={{ false: colors.border, true: colors.accentDark }}
            thumbColor={builtIn.gymEnabled ? colors.accent : colors.textMuted}
          />
        </View>

        <View style={styles.settingRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.settingTitle}>Стирка спортивных вещей</Text>
            <Text style={styles.mutedSmall}>Каждый день · локально в iOS</Text>
          </View>
          <TextInput
            style={styles.timeInput}
            value={builtIn.laundryTime}
            onChangeText={(val) => void updateBuiltIn({ laundryTime: val })}
            maxLength={5}
            keyboardType="numbers-and-punctuation"
          />
          <Switch
            value={builtIn.laundryEnabled}
            onValueChange={(v) => void updateBuiltIn({ laundryEnabled: v })}
            trackColor={{ false: colors.border, true: colors.accentDark }}
            thumbColor={builtIn.laundryEnabled ? colors.accent : colors.textMuted}
          />
        </View>
      </View>

      {/* Custom Reminders */}
      <View style={styles.card}>
        <View style={styles.splitRow}>
          <Text style={[styles.cardTitle, { flex: 1 }]}>Свои напоминания</Text>
          <Pressable style={styles.addSmallBtn} onPress={openAddReminder}>
            <Ionicons name="add" size={16} color={colors.accentInk} />
            <Text style={styles.addSmallText}>Добавить</Text>
          </Pressable>
        </View>

        {reminders.length === 0 ? (
          <Text style={styles.mutedText}>Своих напоминаний пока нет.</Text>
        ) : (
          reminders.map((item) => (
            <View key={item.id} style={styles.remCard}>
              <View style={styles.splitRow}>
                <Text style={styles.remTitle}>{item.title}</Text>
                <Switch
                  value={item.enabled}
                  onValueChange={() => void handleToggleReminder(item)}
                  trackColor={{ false: colors.border, true: colors.accentDark }}
                  thumbColor={item.enabled ? colors.accent : colors.textMuted}
                />
              </View>
              {!!item.body && <Text style={styles.mutedSmall}>{item.body}</Text>}
              <Text style={styles.remMeta}>
                {item.time} · {item.weekdays.map((d) => DAY_KEYS[d]).join(', ')}
              </Text>
              <View style={{ flexDirection: 'row', gap: 16, marginTop: 4 }}>
                <Pressable onPress={() => openEditReminder(item)}>
                  <Text style={[styles.mutedSmall, { color: colors.accent }]}>Изменить</Text>
                </Pressable>
                <Pressable onPress={() => handleDeleteReminder(item)}>
                  <Text style={[styles.mutedSmall, { color: colors.danger }]}>Удалить</Text>
                </Pressable>
              </View>
            </View>
          ))
        )}
      </View>

      {/* Telegram-only server alerts info */}
      <View style={styles.card}>
        <Text style={styles.eyebrow}>СЕРВЕРНЫЕ СОБЫТИЯ → TELEGRAM</Text>
        <Text style={styles.cardTitle}>Hevy, вечерний и недельный отчёты</Text>
        <Text style={styles.mutedText}>
          • Опрос после тренировки в Hevy (через {serverSettings?.checkin.delay_minutes ?? 20} мин) → Telegram{'\n'}
          • Полный вечерний ИИ-отчёт ({serverSettings?.nutrition.time ?? '23:00'}) → Telegram{'\n'}
          • Недельный отчёт с картинкой (Вс {serverSettings?.weekly.time ?? '12:00'}) → Telegram
        </Text>
        {serverSettings && (serverSettings.gym.enabled || serverSettings.laundry.enabled) && (
          <Pressable
            style={[styles.secondaryBtn, { alignSelf: 'stretch', alignItems: 'center' }]}
            onPress={handleDisableServerDuplicates}
            disabled={busy}
          >
            <Text style={styles.secondaryBtnText}>
              {busy
                ? 'Сохраняем…'
                : 'Выключить дубли вещей и стирки на сервере (оставить только iPhone)'}
            </Text>
          </Pressable>
        )}
      </View>

      {/* Server URL & Access Token settings */}
      <View style={styles.card}>
        <Text style={styles.eyebrow}>ПОДКЛЮЧЕНИЕ К БЭКЕНДУ</Text>
        <Text style={styles.mutedSmall}>Адрес сервера (Render или Hugging Face Space)</Text>
        <TextInput
          style={styles.input}
          value={serverUrl}
          onChangeText={setServerUrl}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="https://твой-ник-fitpulse.hf.space"
          placeholderTextColor={colors.textMuted}
        />
        <Text style={styles.mutedSmall}>Ключ доступа (HEALTH_IMPORT_TOKEN)</Text>
        <TextInput
          style={styles.input}
          value={apiToken}
          onChangeText={setApiToken}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          placeholder="Вставь свой HEALTH_IMPORT_TOKEN…"
          placeholderTextColor={colors.textMuted}
        />
        <Pressable style={styles.primaryBtn} onPress={handleSaveServerUrl}>
          <Text style={styles.primaryBtnText}>Сохранить сервер и ключ</Text>
        </Pressable>
      </View>

      {/* Reminder Editor Modal */}
      <Modal
        visible={modalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setModalOpen(false)}
      >
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <ScrollView
            contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end' }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
          >
            <View style={styles.modalCard}>
            <View style={styles.splitRow}>
              <Text style={styles.modalTitle}>
                {editingId ? 'Изменить напоминание' : 'Новое напоминание'}
              </Text>
              <Pressable onPress={() => setModalOpen(false)}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>

            <TextInput
              style={styles.input}
              placeholder="Название (напр. Выпить воду)"
              placeholderTextColor={colors.textMuted}
              value={draft.title}
              onChangeText={(t) => setDraft({ ...draft, title: t })}
            />
            <TextInput
              style={styles.input}
              placeholder="Текст (необязательно)"
              placeholderTextColor={colors.textMuted}
              value={draft.body}
              onChangeText={(b) => setDraft({ ...draft, body: b })}
            />
            <View style={styles.splitRow}>
              <Text style={styles.mutedText}>Время (ЧЧ:ММ)</Text>
              <TextInput
                style={styles.timeInput}
                value={draft.time}
                onChangeText={(tm) => setDraft({ ...draft, time: tm })}
                maxLength={5}
                keyboardType="numbers-and-punctuation"
              />
            </View>
            <View style={{ flexDirection: 'row', gap: 5 }}>
              {DAY_KEYS.map((day, idx) => {
                const active = draft.weekdays.includes(idx);
                return (
                  <Pressable
                    key={day}
                    onPress={() => {
                      const nextDays = active
                        ? draft.weekdays.filter((d) => d !== idx)
                        : [...draft.weekdays, idx].sort();
                      setDraft({ ...draft, weekdays: nextDays });
                    }}
                    style={[styles.dayBtn, active && styles.dayBtnActive]}
                  >
                    <Text style={[styles.dayBtnText, active && styles.dayBtnTextActive]}>
                      {day}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              style={[styles.primaryBtn, busy && { opacity: 0.5 }]}
              disabled={busy}
              onPress={handleSaveReminder}
            >
              <Text style={styles.primaryBtnText}>
                {busy ? 'Сохраняем…' : 'Сохранить'}
              </Text>
            </Pressable>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 14, paddingBottom: 60, gap: 14 },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  backBtn: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  backText: { fontSize: 14, color: colors.accent, fontWeight: '600' },
  pageTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.accentBg,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: radius.md,
    padding: 12,
  },
  statusBannerText: { flex: 1, fontSize: 12, color: colors.text },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    gap: 12,
  },
  eyebrow: { fontSize: 10, letterSpacing: 1.2, color: colors.textSecondary, fontWeight: '600' },
  cardTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  mutedText: { fontSize: 12, color: colors.textSecondary, lineHeight: 18 },
  mutedSmall: { fontSize: 11, color: colors.textMuted },
  splitRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  settingRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  settingTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
  timeInput: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 7,
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
    minWidth: 66,
    textAlign: 'center',
  },
  addSmallBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: colors.accent,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.sm,
  },
  addSmallText: { fontSize: 12, fontWeight: '700', color: colors.accentInk },
  remCard: {
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    padding: 12,
    gap: 4,
  },
  remTitle: { fontSize: 14, fontWeight: '700', color: colors.text, flex: 1 },
  remMeta: { fontSize: 12, color: colors.textSecondary },
  primaryBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.md,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  primaryBtnText: { fontSize: 13, fontWeight: '700', color: colors.accentInk },
  secondaryBtn: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  secondaryBtnText: { fontSize: 12, fontWeight: '600', color: colors.accent, textAlign: 'center' },
  input: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 13,
    paddingVertical: 11,
    color: colors.text,
    fontSize: 14,
  },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.68)', justifyContent: 'flex-end' },
  modalCard: {
    backgroundColor: colors.surface,
    borderRadius: 26,
    borderWidth: 1,
    borderColor: colors.border,
    marginHorizontal: 10,
    marginBottom: 12,
    padding: 20,
    gap: 12,
  },
  modalTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  dayBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: radius.sm,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
  },
  dayBtnActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  dayBtnText: { fontSize: 11, color: colors.textSecondary, fontWeight: '600' },
  dayBtnTextActive: { color: colors.accentInk, fontWeight: '700' },
});
