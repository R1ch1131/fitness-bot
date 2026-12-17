import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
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
import { api } from '../api';
import {
  formatClockOmsk,
  formatShortDateRu,
  formatSleepDuration,
  shiftIsoDate,
} from '../dateUtils';
import { getHealthKey, setHealthKey } from '../storage';
import { colors, radius } from '../theme';
import type { SleepResponse, WeeklyResponse } from '../types';

interface Props {
  data: WeeklyResponse | null;
  selectedWeek: string;
  currentWeekStart: string;
  loading: boolean;
  error: string;
  onSelectWeek: (weekStart: string) => void;
  onRefresh: () => void;
}

const FORECAST_TEXT: Record<string, string> = {
  insufficient: 'Для прогноза нужны взвешивания хотя бы за 7 дней.',
  stale: 'Для новой даты прогноза нужен свежий замер веса.',
  reached: 'Цель достигнута по последнему замеру!',
  projected: 'Ориентир при сохранении тренда за последние 28 дней.',
  not_losing: 'По последним замерам устойчивого снижения пока нет.',
};

const fmtKg = (v: number | null | undefined) =>
  v == null ? '—' : v.toFixed(1).replace('.', ',');

export const WeeklyScreen: React.FC<Props> = ({
  data,
  selectedWeek,
  currentWeekStart,
  loading,
  error,
  onSelectWeek,
  onRefresh,
}) => {
  const [imageInfo, setImageInfo] = useState<{ uri: string; headers?: Record<string, string> } | null>(null);
  const [imageError, setImageError] = useState(false);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  // Sleep state
  const [healthConnected, setHealthConnected] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [sleep, setSleep] = useState<SleepResponse | null>(null);
  const [sleepLoading, setSleepLoading] = useState(false);
  const [sleepError, setSleepError] = useState('');

  const weekStart = data?.period_start || selectedWeek || currentWeekStart;
  const weekEnd = data?.period_end || shiftIsoDate(weekStart, 6);
  const canGoNext = weekStart < currentWeekStart;

  useEffect(() => {
    let active = true;
    setImageError(false);
    void api.getWeeklyImageInfo(weekStart).then((info) => {
      if (active) setImageInfo({ ...info, uri: `${info.uri}&rev=${encodeURIComponent(data?.as_of || '')}` });
    });
    return () => {
      active = false;
    };
  }, [weekStart, data?.as_of]);

  const loadSleep = async (explicitToken?: string) => {
    setSleepLoading(true);
    setSleepError('');
    try {
      const res = await api.getSleep(weekStart, explicitToken);
      setSleep(res);
      setHealthConnected(true);
    } catch (e: any) {
      setSleepError(e?.message || 'Не удалось загрузить сон.');
    } finally {
      setSleepLoading(false);
    }
  };

  useEffect(() => {
    void getHealthKey().then((tok) => {
      if (tok) {
        setHealthConnected(true);
        void loadSleep(tok);
      } else {
        setHealthConnected(false);
        setSleep(null);
      }
    });
  }, [weekStart]);

  const handleConnectHealth = async () => {
    const clean = tokenInput.trim();
    if (!clean) return;
    setSleepLoading(true);
    setSleepError('');
    try {
      const res = await api.getSleep(weekStart, clean);
      await setHealthKey(clean);
      setSleep(res);
      setHealthConnected(true);
      setTokenInput('');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (e: any) {
      setSleepError(e?.message || 'Неверный ключ или сервер недоступен.');
    } finally {
      setSleepLoading(false);
    }
  };

  const handleDisconnectHealth = () => {
    Alert.alert('Отключить ключ сна?', 'Ключ удалится с телефона, данные на сервере останутся.', [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Отключить',
        style: 'destructive',
        onPress: async () => {
          await setHealthKey('');
          setHealthConnected(false);
          setSleep(null);
        },
      },
    ]);
  };

  const forecast = data?.goal_forecast;
  const nights = [...(sleep?.nights || [])].sort((a, b) => b.date.localeCompare(a.date));

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={90}
    >
      <ScrollView
        ref={scrollRef}
        style={styles.container}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets
        refreshControl={
          <RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={colors.accent} />
        }
      >
      <View>
        <Text style={styles.eyebrow}>БОЛЬШАЯ КАРТИНА</Text>
        <Text style={styles.title}>Неделя в движении</Text>
      </View>

      {/* Week Selector */}
      <View style={styles.weekSelector}>
        <Pressable
          style={styles.navBtn}
          onPress={() => {
            Haptics.selectionAsync().catch(() => {});
            onSelectWeek(shiftIsoDate(weekStart, -7));
          }}
        >
          <Ionicons name="chevron-back" size={18} color={colors.text} />
        </Pressable>
        <View style={{ alignItems: 'center' }}>
          <Text style={styles.weekRangeText}>
            {formatShortDateRu(weekStart)} — {formatShortDateRu(weekEnd)}
          </Text>
          <Text style={styles.mutedSmall}>по Омску (UTC+6)</Text>
        </View>
        <Pressable
          style={[styles.navBtn, !canGoNext && { opacity: 0.35 }]}
          disabled={!canGoNext}
          onPress={() => {
            Haptics.selectionAsync().catch(() => {});
            onSelectWeek(shiftIsoDate(weekStart, 7));
          }}
        >
          <Ionicons name="chevron-forward" size={18} color={colors.text} />
        </Pressable>
      </View>

      {!!error && <Text style={styles.errorText}>{error}</Text>}

      {/* Key Weekly Numbers */}
      {data && (
        <View style={styles.kpiRow}>
          <View style={styles.kpiBox}>
            <Text style={styles.kpiLbl}>Тренировки</Text>
            <Text style={styles.kpiVal}>{data.workout_count}</Text>
            <Text style={styles.mutedSmall}>{Math.round(data.tonnage_kg)} кг</Text>
          </View>
          <View style={styles.kpiBox}>
            <Text style={styles.kpiLbl}>Ср. калории</Text>
            <Text style={styles.kpiVal}>
              {data.averages.calories != null ? Math.round(data.averages.calories) : '—'}
            </Text>
            <Text style={styles.mutedSmall}>{data.averages.tracked_days} дн.</Text>
          </View>
          <View style={styles.kpiBox}>
            <Text style={styles.kpiLbl}>Ср. белок</Text>
            <Text style={styles.kpiVal}>
              {data.averages.protein != null ? `${Math.round(data.averages.protein)}г` : '—'}
            </Text>
            <Text style={styles.mutedSmall}>
              Вес: {data.weight_change != null ? `${data.weight_change > 0 ? '+' : ''}${data.weight_change} кг` : '—'}
            </Text>
          </View>
        </View>
      )}

      {/* Goal Forecast Card */}
      <View style={styles.card}>
        <View style={styles.cardTitleRow}>
          <View style={styles.iconCircle}>
            <Ionicons name="flag-outline" size={18} color={colors.accent} />
          </View>
          <View>
            <Text style={styles.cardTitle}>К цели {forecast?.goal_weight ?? 80} кг</Text>
            <Text style={styles.mutedSmall}>
              {forecast
                ? `${forecast.source === 'apple_health' ? 'Apple Здоровье' : 'YAZIO'} · ${formatShortDateRu(forecast.as_of)}`
                : 'Загружаем историю веса…'}
            </Text>
          </View>
        </View>

        <View style={styles.forecastTop}>
          <View>
            <Text style={styles.eyebrow}>ПОСЛЕДНИЙ ВЕС</Text>
            <Text style={styles.bigWeight}>
              {fmtKg(forecast?.current_weight)} <Text style={styles.bigWeightUnit}>кг</Text>
            </Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={styles.mutedSmall}>Старт · {fmtKg(forecast?.start_weight ?? 103)} кг</Text>
            <Text style={[styles.mutedSmall, { color: colors.accent, fontWeight: '700', marginTop: 4 }]}>
              Пройдено {fmtKg(forecast?.progress_percent)}%
            </Text>
          </View>
        </View>

        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${forecast?.progress_percent ?? 0}%` }]} />
        </View>
        <View style={styles.splitRow}>
          <Text style={styles.mutedSmall}>Сброшено {fmtKg(forecast?.lost_kg)} кг</Text>
          <Text style={styles.mutedSmall}>Осталось {fmtKg(forecast?.remaining_kg)} кг</Text>
        </View>

        <View style={styles.trendRow}>
          <Ionicons name="trending-down" size={16} color={colors.accent} />
          <Text style={styles.mutedText}>Тренд веса</Text>
          <Text style={styles.trendVal}>
            {forecast?.rate_kg_week == null
              ? 'Мало замеров'
              : `${forecast.rate_kg_week > 0 ? '−' : '+'}${fmtKg(Math.abs(forecast.rate_kg_week))} кг / нед.`}
          </Text>
        </View>

        {forecast?.milestones && (
          <View style={{ gap: 6 }}>
            {forecast.milestones.map((m) => (
              <View key={m.weight} style={styles.milestoneRow}>
                <Ionicons
                  name={m.reached ? 'checkmark-circle' : 'flag-outline'}
                  size={16}
                  color={m.reached ? colors.accent : colors.sleep}
                />
                <Text style={styles.milestoneWeight}>{m.weight} кг</Text>
                <Text style={[styles.milestoneEta, m.reached && { color: colors.accent }]}>
                  {m.reached ? 'Достигнут' : m.eta ? `≈ ${formatShortDateRu(m.eta)}` : 'Пока без даты'}
                </Text>
              </View>
            ))}
          </View>
        )}

        {forecast && (
          <Text style={styles.mutedSmall}>{FORECAST_TEXT[forecast.status] || ''}</Text>
        )}
      </View>

      {/* Weekly Infographic Card */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Инфографика недели</Text>
        <View style={styles.infographicWrap}>
          {imageInfo && !imageError ? (
            <Image
              source={{ uri: imageInfo.uri, headers: imageInfo.headers }}
              style={styles.infographic}
              resizeMode="contain"
              onError={() => setImageError(true)}
            />
          ) : (
            <View style={styles.infographicPlaceholder}>
              {imageError ? (
                <Text style={styles.mutedText}>Картинка временно недоступна — потяни вниз для обновления.</Text>
              ) : (
                <ActivityIndicator color={colors.accent} />
              )}
            </View>
          )}
        </View>
      </View>

      {/* Apple Watch Sleep Card */}
      <View style={styles.card}>
        <View style={[styles.cardTitleRow, { justifyContent: 'space-between' }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={[styles.iconCircle, { backgroundColor: 'rgba(150, 119, 172, 0.16)' }]}>
              <Ionicons name="moon-outline" size={18} color={colors.sleep} />
            </View>
            <View>
              <Text style={styles.cardTitle}>Сон · Apple Watch</Text>
              <Text style={styles.mutedSmall}>
                {sleep?.average_minutes != null
                  ? `Среднее: ${formatSleepDuration(sleep.average_minutes)}`
                  : 'Импорт из Apple Health'}
              </Text>
            </View>
          </View>
          {healthConnected && (
            <Pressable onPress={handleDisconnectHealth} hitSlop={8}>
              <Ionicons name="log-out-outline" size={18} color={colors.textMuted} />
            </Pressable>
          )}
        </View>

        {!!sleepError && <Text style={styles.errorText}>{sleepError}</Text>}

        {!healthConnected ? (
          <View style={{ gap: 10 }}>
            <Text style={styles.mutedText}>
              Вставь свой HEALTH_IMPORT_TOKEN (тот же, что в команде iPhone), чтобы видеть сон за неделю.
            </Text>
            <TextInput
              style={styles.input}
              placeholder="Ключ импорта сна…"
              placeholderTextColor={colors.textMuted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              value={tokenInput}
              onChangeText={setTokenInput}
              onFocus={() => {
                setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 180);
              }}
              onSubmitEditing={() => void handleConnectHealth()}
            />
            <Pressable
              style={[styles.primaryBtn, (!tokenInput.trim() || sleepLoading) && { opacity: 0.5 }]}
              disabled={!tokenInput.trim() || sleepLoading}
              onPress={handleConnectHealth}
            >
              <Text style={styles.primaryBtnText}>
                {sleepLoading ? 'Подключаем…' : 'Подключить сон'}
              </Text>
            </Pressable>
          </View>
        ) : sleepLoading && !nights.length ? (
          <ActivityIndicator color={colors.sleep} style={{ marginVertical: 14 }} />
        ) : nights.length === 0 ? (
          <Text style={styles.mutedText}>За эту неделю пока нет записей сна.</Text>
        ) : (
          <View style={{ gap: 10 }}>
            {nights.map((night) => {
              const total =
                night.core_minutes +
                night.deep_minutes +
                night.rem_minutes +
                night.asleep_minutes;
              return (
                <View key={night.date} style={styles.nightCard}>
                  <View style={styles.splitRow}>
                    <Text style={styles.nightDate}>{formatShortDateRu(night.date)}</Text>
                    <Text style={styles.nightTotal}>
                      {formatSleepDuration(night.sleep_minutes)}
                    </Text>
                  </View>
                  <Text style={styles.mutedSmall}>
                    {formatClockOmsk(night.start)} — {formatClockOmsk(night.end)}
                  </Text>
                  {total > 0 && (
                    <View style={styles.sleepBar}>
                      {night.core_minutes > 0 && (
                        <View style={{ flex: night.core_minutes, backgroundColor: colors.sleepCore }} />
                      )}
                      {night.deep_minutes > 0 && (
                        <View style={{ flex: night.deep_minutes, backgroundColor: colors.sleepDeep }} />
                      )}
                      {night.rem_minutes > 0 && (
                        <View style={{ flex: night.rem_minutes, backgroundColor: colors.sleepRem }} />
                      )}
                      {night.asleep_minutes > 0 && (
                        <View style={{ flex: night.asleep_minutes, backgroundColor: colors.sleepOther }} />
                      )}
                    </View>
                  )}
                  <View style={styles.sleepLegend}>
                    <Text style={styles.mutedSmall}>Баз: {formatSleepDuration(night.core_minutes)}</Text>
                    <Text style={styles.mutedSmall}>Глуб: {formatSleepDuration(night.deep_minutes)}</Text>
                    <Text style={styles.mutedSmall}>REM: {formatSleepDuration(night.rem_minutes)}</Text>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 14, paddingBottom: 110, gap: 14 },
  eyebrow: { fontSize: 10, letterSpacing: 1.2, color: colors.textSecondary, fontWeight: '600' },
  title: { fontSize: 22, fontWeight: '700', color: colors.text, marginTop: 2 },
  weekSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
  },
  navBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  weekRangeText: { fontSize: 14, fontWeight: '700', color: colors.text },
  kpiRow: { flexDirection: 'row', gap: 8 },
  kpiBox: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    alignItems: 'center',
    gap: 2,
  },
  kpiLbl: { fontSize: 10, color: colors.textMuted, fontWeight: '600' },
  kpiVal: { fontSize: 18, fontWeight: '700', color: colors.text },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    gap: 12,
  },
  cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  iconCircle: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: colors.accentBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  forecastTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  bigWeight: { fontSize: 28, fontWeight: '700', color: colors.text, marginTop: 2 },
  bigWeightUnit: { fontSize: 14, color: colors.textSecondary, fontWeight: '500' },
  progressTrack: { height: 7, borderRadius: 4, backgroundColor: colors.bg, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: colors.accent, borderRadius: 4 },
  splitRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  trendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    padding: 11,
  },
  trendVal: { marginLeft: 'auto', fontSize: 13, fontWeight: '700', color: colors.text },
  milestoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  milestoneWeight: { fontSize: 13, fontWeight: '700', color: colors.text },
  milestoneEta: { marginLeft: 'auto', fontSize: 12, color: colors.textSecondary },
  infographicWrap: {
    width: '100%',
    aspectRatio: 1080 / 1560,
    borderRadius: radius.lg,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    overflow: 'hidden',
  },
  infographic: { width: '100%', height: '100%' },
  infographicPlaceholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  nightCard: {
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    padding: 12,
    gap: 6,
  },
  nightDate: { fontSize: 13, fontWeight: '700', color: colors.text },
  nightTotal: { fontSize: 13, fontWeight: '700', color: colors.sleep },
  sleepBar: {
    height: 8,
    borderRadius: 5,
    overflow: 'hidden',
    flexDirection: 'row',
    backgroundColor: colors.surfaceElevated,
  },
  sleepLegend: { flexDirection: 'row', justifyContent: 'space-between' },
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
  primaryBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.md,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryBtnText: { fontSize: 14, fontWeight: '700', color: colors.accentInk },
  mutedText: { fontSize: 12, color: colors.textSecondary },
  mutedSmall: { fontSize: 11, color: colors.textMuted },
  errorText: { fontSize: 12, color: colors.danger },
});
