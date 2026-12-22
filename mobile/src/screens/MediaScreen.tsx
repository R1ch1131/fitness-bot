import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../api';
import { readJson, writeJson } from '../storage';
import { colors, radius } from '../theme';
import type { CatalogInfo, MediaDraft, MediaItem, MediaKind, MediaStatus } from '../types';
import { EnergyDrinksScreen } from './EnergyDrinksScreen';
import { CatalogSearchCard } from '../components/CatalogSearchCard';

const KIND_ORDER: MediaKind[] = ['game', 'anime', 'movie', 'series'];

const KIND_META: Record<MediaKind, { label: string; icon: keyof typeof Ionicons.glyphMap }> = {
  game: { label: 'Игры', icon: 'game-controller-outline' },
  anime: { label: 'Аниме', icon: 'sparkles-outline' },
  movie: { label: 'Фильмы', icon: 'film-outline' },
  series: { label: 'Сериалы', icon: 'tv-outline' },
};

const STATUS_LABELS: Record<MediaStatus, string> = {
  planned: 'В планах',
  active: 'В процессе',
  finished: 'Завершено',
};

function formatPlaytime(item: MediaItem): string | null {
  const mins = item.steam_appid
    ? item.steam_playtime_minutes
    : item.manual_playtime_minutes ?? item.steam_playtime_minutes;
  if (!mins || mins <= 0) return null;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m} мин`;
  return m > 0 ? `${h} ч ${m} мин` : `${h} ч`;
}

function formatRating(score: number): string {
  return Number.isInteger(score) ? String(score) : score.toFixed(1).replace(/\.0$/, '');
}

/**
 * Adaptive poster component matching the PWA look:
 * - Prefers vertical Steam library_600x900 posters for Steam games & catalog posters for movies/series/anime.
 * - Uses a blurred ambient backdrop + crisp `contain` foreground so horizontal/mismatched images never stretch or crop awkwardly.
 * - Displays a prominent gold rating badge (and optional top rank) + bottom status pill.
 */
const MediaPoster: React.FC<{ item: MediaItem; rank: number | null }> = ({ item, rank }) => {
  const [failed, setFailed] = useState<string[]>([]);

  const candidates = useMemo(() => {
    const list: string[] = [];
    if (item.cover_image) list.push(item.cover_image);
    if (item.catalog?.image) list.push(item.catalog.image);
    if (item.steam_appid) {
      list.push(`https://cdn.akamai.steamstatic.com/steam/apps/${item.steam_appid}/library_600x900.jpg`);
      if (item.steam_header_image) list.push(item.steam_header_image);
      list.push(`https://cdn.akamai.steamstatic.com/steam/apps/${item.steam_appid}/header.jpg`);
    } else if (item.steam_header_image) {
      list.push(item.steam_header_image);
    }
    return Array.from(new Set(list));
  }, [item.cover_image, item.catalog?.image, item.steam_appid, item.steam_header_image]);

  useEffect(() => {
    setFailed([]);
  }, [item.id, item.cover_image, item.catalog?.image, item.steam_appid]);

  const activeUrl = candidates.find((u) => !failed.includes(u)) || null;

  return (
    <View style={styles.posterBox}>
      {activeUrl ? (
        <>
          <Image
            source={{ uri: activeUrl }}
            style={styles.posterBackdrop}
            resizeMode="cover"
            blurRadius={18}
          />
          <View style={styles.posterScrim} />
          <Image
            source={{ uri: activeUrl }}
            style={styles.posterForeground}
            resizeMode="contain"
            onError={() =>
              setFailed((prev) => (prev.includes(activeUrl) ? prev : [...prev, activeUrl]))
            }
          />
        </>
      ) : (
        <View style={styles.posterFallback}>
          <Ionicons name={KIND_META[item.kind].icon} size={28} color={colors.accent} />
        </View>
      )}

      {/* Top-left rank pill for rated items */}
      {rank != null && (
        <View style={styles.rankBadge}>
          <Text style={styles.rankText}>#{rank}</Text>
        </View>
      )}

      {/* Prominent Top-right rating badge */}
      {item.rating != null && (
        <View style={styles.ratingBadge}>
          <Ionicons name="star" size={13} color={colors.gold} />
          <Text style={styles.ratingBadgeText}>{formatRating(item.rating)}</Text>
        </View>
      )}

      {/* Bottom status pill */}
      <View style={styles.statusOverlay}>
        <Text style={styles.statusOverlayText} numberOfLines={1}>
          {STATUS_LABELS[item.status]}
        </Text>
      </View>
    </View>
  );
};

export const MediaScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const [energyOpen, setEnergyOpen] = useState(false);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [kind, setKind] = useState<MediaKind>('game');
  const [filtersByKind, setFiltersByKind] = useState<Record<MediaKind, MediaStatus | 'all'>>({
    game: 'finished',
    movie: 'all',
    series: 'all',
    anime: 'all',
  });
  const statusFilter = filtersByKind[kind];
  const setStatusFilter = (next: MediaStatus | 'all') =>
    setFiltersByKind((prev) => ({ ...prev, [kind]: next }));

  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [syncingSteam, setSyncingSteam] = useState(false);
  const [syncingShikimori, setSyncingShikimori] = useState(false);
  const [incrementingId, setIncrementingId] = useState<string | null>(null);
  const [ratingTarget, setRatingTarget] = useState<MediaItem | null>(null);
  const [quickRatingInput, setQuickRatingInput] = useState('');
  const [savingQuickRating, setSavingQuickRating] = useState(false);
  const [error, setError] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<MediaItem | null>(null);
  const [title, setTitle] = useState('');
  const [draftStatus, setDraftStatus] = useState<MediaStatus>('planned');
  const [rating, setRating] = useState('');
  const [progress, setProgress] = useState('0');
  const [total, setTotal] = useState('');
  const [hours, setHours] = useState('');
  const [notes, setNotes] = useState('');
  const [draftCover, setDraftCover] = useState<string | null>(null);
  const [draftCatalog, setDraftCatalog] = useState<CatalogInfo | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setRefreshing(true);
    setError('');
    try {
      const res = await api.getMedia();
      setItems(res.items || []);
      await writeJson('media', res.items || []);
    } catch (e: any) {
      setError(e?.message || 'Не удалось загрузить коллекцию «Досуг».');
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void readJson<MediaItem[]>('media', []).then((cached) => {
      if (cached.length) setItems(cached);
    });
    void load();
  }, []);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    // Priority:
    // 0 = just finished & waiting for your rating (e.g. 12/12 without score -> stays right at the top!)
    // 1 = currently watching/playing ('active')
    // 2 = finished with rating (your ranked Top list)
    // 3 = planned
    const getPriority = (it: MediaItem) => {
      if (it.status === 'finished' && it.rating == null) return 0;
      if (it.status === 'active') return 1;
      if (it.status === 'finished') return 2;
      return 3;
    };
    return items
      .filter((it) => it.kind === kind)
      .filter((it) => statusFilter === 'all' || it.status === statusFilter)
      .filter((it) => !q || it.title.toLowerCase().includes(q))
      .sort((a, b) => {
        const stDiff = getPriority(a) - getPriority(b);
        if (stDiff !== 0) return stDiff;
        const ratingDiff = (b.rating ?? -1) - (a.rating ?? -1);
        if (ratingDiff !== 0) return ratingDiff;
        return b.updated_at.localeCompare(a.updated_at);
      });
  }, [items, kind, statusFilter, search]);

  if (energyOpen) {
    return <EnergyDrinksScreen onBack={() => setEnergyOpen(false)} />;
  }

  const handleSyncSteam = async () => {
    if (syncingSteam) return;
    setSyncingSteam(true);
    try {
      const res = await api.syncSteam();
      if (Array.isArray(res.items)) {
        setItems(res.items);
        await writeJson('media', res.items);
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      Alert.alert('Steam синхронизирован', res.message || 'Игры из Steam обновлены.');
    } catch (e: any) {
      Alert.alert('Ошибка Steam', e?.message || 'Не удалось синхронизировать Steam.');
    } finally {
      setSyncingSteam(false);
    }
  };

  const handleSyncShikimori = async () => {
    if (syncingShikimori) return;
    setSyncingShikimori(true);
    try {
      const res = await api.syncShikimori('R1ch1131');
      if (Array.isArray(res.items)) {
        setItems(res.items);
        await writeJson('media', res.items);
      }
      const s = res.shikimori_sync;
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      Alert.alert(
        'Shikimori синхронизирован',
        s
          ? `Профиль ${s.username}: найдено ${s.matched}, добавлено ${s.added}, обновлено ${s.updated}.`
          : 'Список аниме обновлён.'
      );
    } catch (e: any) {
      Alert.alert(
        'Ошибка Shikimori',
        e?.message || 'Не удалось синхронизировать Shikimori (убедись, что бэкенд на Render обновлён).'
      );
    } finally {
      setSyncingShikimori(false);
    }
  };

  const handlePlusOneEpisode = async (item: MediaItem) => {
    if (incrementingId) return;
    const nextProgress =
      item.total != null ? Math.min(item.total, (item.progress || 0) + 1) : (item.progress || 0) + 1;
    const nextStatus: MediaStatus =
      item.total != null && nextProgress >= item.total ? 'finished' : 'active';

    setIncrementingId(item.id);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});

    // Optimistic update
    setItems((prev) =>
      prev.map((it) =>
        it.id === item.id ? { ...it, progress: nextProgress, status: nextStatus } : it
      )
    );

    try {
      const draft: MediaDraft = {
        title: item.title,
        kind: item.kind,
        status: nextStatus,
        progress: nextProgress,
        total: item.total,
        rating: item.rating,
        notes: item.notes || '',
        cover_image: item.cover_image ?? null,
        catalog: item.catalog ?? null,
      };
      const res = await api.updateMedia(item.id, draft);
      if (Array.isArray(res.items)) {
        setItems(res.items);
        await writeJson('media', res.items);
        const updatedItem = res.items.find((it) => it.id === item.id);
        if (updatedItem && updatedItem.status === 'finished' && updatedItem.rating == null) {
          // Just finished 12/12! Offer a 1-tap rating prompt right away.
          setRatingTarget(updatedItem);
          setQuickRatingInput('');
        }
      }
    } catch (e: any) {
      Alert.alert('Ошибка', e?.message || 'Не удалось обновить серию.');
      void load();
    } finally {
      setIncrementingId(null);
    }
  };

  const handleSaveQuickRating = async (scoreOverride?: number) => {
    if (!ratingTarget || savingQuickRating) return;
    const score =
      scoreOverride != null
        ? scoreOverride
        : parseFloat(quickRatingInput.trim().replace(',', '.'));
    if (!Number.isFinite(score) || score < 0 || score > 10) {
      Alert.alert('Проверь оценку', 'Введи число от 0 до 10 (например, 8.5).');
      return;
    }
    setSavingQuickRating(true);
    try {
      const draft: MediaDraft = {
        title: ratingTarget.title,
        kind: ratingTarget.kind,
        status: ratingTarget.status,
        progress: ratingTarget.progress,
        total: ratingTarget.total,
        rating: Math.round(score * 10) / 10,
        notes: ratingTarget.notes || '',
        cover_image: ratingTarget.cover_image ?? null,
        catalog: ratingTarget.catalog ?? null,
        manual_playtime_minutes: ratingTarget.manual_playtime_minutes ?? null,
      };
      const res = await api.updateMedia(ratingTarget.id, draft);
      if (Array.isArray(res.items)) {
        setItems(res.items);
        await writeJson('media', res.items);
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setRatingTarget(null);
      setQuickRatingInput('');
    } catch (e: any) {
      Alert.alert('Ошибка сохранения', e?.message || 'Не удалось сохранить оценку.');
    } finally {
      setSavingQuickRating(false);
    }
  };

  const openAdd = () => {
    setEditing(null);
    setTitle('');
    setDraftStatus('planned');
    setRating('');
    setProgress('0');
    setTotal('');
    setHours('');
    setNotes('');
    setDraftCover(null);
    setDraftCatalog(null);
    setModalOpen(true);
  };

  const openEdit = (item: MediaItem) => {
    setEditing(item);
    setTitle(item.title);
    setDraftStatus(item.status);
    setRating(item.rating != null ? String(item.rating) : '');
    setProgress(String(item.progress || 0));
    setTotal(item.total != null ? String(item.total) : '');
    setHours(
      item.manual_playtime_minutes != null
        ? String(Math.round((item.manual_playtime_minutes / 60) * 10) / 10)
        : ''
    );
    setNotes(item.notes || '');
    setDraftCover(item.cover_image ?? null);
    setDraftCatalog(item.catalog ?? null);
    setModalOpen(true);
  };

  const handleSave = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      const parsedRating = rating.trim() ? parseFloat(rating.replace(',', '.')) : null;
      const parsedHours = hours.trim() ? parseFloat(hours.replace(',', '.')) : null;
      const draft: MediaDraft = {
        title: title.trim(),
        kind: editing ? editing.kind : kind,
        status: draftStatus,
        progress: Math.max(0, parseInt(progress, 10) || 0),
        total: total.trim() ? Math.max(1, parseInt(total, 10) || 1) : null,
        rating:
          parsedRating != null && Number.isFinite(parsedRating)
            ? Math.min(10, Math.max(0, parsedRating))
            : null,
        notes: notes.trim(),
        cover_image: draftCover,
        catalog: draftCatalog,
        manual_playtime_minutes:
          parsedHours != null && Number.isFinite(parsedHours) && parsedHours >= 0
            ? Math.round(parsedHours * 60)
            : editing?.manual_playtime_minutes ?? null,
      };
      const res = editing
        ? await api.updateMedia(editing.id, draft)
        : await api.createMedia(draft);
      setItems(res.items || []);
      await writeJson('media', res.items || []);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setModalOpen(false);
    } catch (e: any) {
      Alert.alert('Ошибка сохранения', e?.message || 'Не удалось сохранить.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = (item: MediaItem) => {
    Alert.alert('Удалить запись?', `«${item.title}» будет удалена из «Досуга».`, [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Удалить',
        style: 'destructive',
        onPress: async () => {
          try {
            const res = await api.deleteMedia(item.id);
            setItems(res.items || []);
            await writeJson('media', res.items || []);
          } catch (e: any) {
            Alert.alert('Ошибка', e?.message || 'Не удалось удалить.');
          }
        },
      },
    ]);
  };

  let ratedCounter = 0;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={load} tintColor={colors.accent} />
        }
      >
        {/* Top Heading + Energy Drinks Shortcut */}
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.eyebrow}>КОЛЛЕКЦИЯ И ТОП</Text>
            <Text style={styles.title}>Досуг</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable style={styles.energyChip} onPress={() => setEnergyOpen(true)}>
              <Ionicons name="flash" size={14} color={colors.gold} />
              <Text style={styles.energyChipText}>Энергетики</Text>
            </Pressable>
            {kind === 'game' && (
              <Pressable
                style={styles.steamBtn}
                onPress={handleSyncSteam}
                disabled={syncingSteam}
              >
                {syncingSteam ? (
                  <ActivityIndicator size="small" color={colors.accent} />
                ) : (
                  <Ionicons name="refresh" size={15} color={colors.accent} />
                )}
                <Text style={styles.steamBtnText}>Steam</Text>
              </Pressable>
            )}
            {kind === 'anime' && (
              <Pressable
                style={styles.steamBtn}
                onPress={handleSyncShikimori}
                disabled={syncingShikimori}
              >
                {syncingShikimori ? (
                  <ActivityIndicator size="small" color={colors.accent} />
                ) : (
                  <Ionicons name="sync-outline" size={15} color={colors.accent} />
                )}
                <Text style={styles.steamBtnText}>Shikimori</Text>
              </Pressable>
            )}
          </View>
        </View>

        {/* Kind Tabs */}
        <View style={styles.kindRow}>
          {KIND_ORDER.map((k) => {
            const active = kind === k;
            return (
              <Pressable
                key={k}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setKind(k);
                }}
                style={[styles.kindBtn, active && styles.kindBtnActive]}
              >
                <Ionicons
                  name={KIND_META[k].icon}
                  size={14}
                  color={active ? colors.accent : colors.textSecondary}
                />
                <Text style={[styles.kindText, active && styles.kindTextActive]}>
                  {KIND_META[k].label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Search */}
        <View style={styles.searchWrap}>
          <Ionicons name="search" size={16} color={colors.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Найти свой мир…"
            placeholderTextColor={colors.textMuted}
            value={search}
            onChangeText={setSearch}
          />
          {!!search && (
            <Pressable onPress={() => setSearch('')} hitSlop={8}>
              <Ionicons name="close-circle" size={16} color={colors.textMuted} />
            </Pressable>
          )}
        </View>

        {/* Status Filter */}
        <View style={styles.filterBar}>
          {(['all', 'active', 'planned', 'finished'] as const).map((st) => {
            const active = statusFilter === st;
            const label = st === 'all' ? 'Все' : STATUS_LABELS[st];
            return (
              <Pressable
                key={st}
                onPress={() => setStatusFilter(st)}
                style={[styles.filterPill, active && styles.filterPillActive]}
              >
                <Text style={[styles.filterText, active && styles.filterTextActive]}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {!!error && <Text style={styles.errorText}>{error}</Text>}

        {visible.length === 0 ? (
          <View style={styles.emptyCard}>
            <Ionicons name={KIND_META[kind].icon} size={30} color={colors.textMuted} />
            <Text style={styles.mutedText}>Пока нет записей в этой категории</Text>
          </View>
        ) : (
          visible.map((item) => {
            const rank = item.rating != null ? ++ratedCounter : null;
            const timeLabel = formatPlaytime(item);
            const genres =
              item.steam_genres?.length
                ? item.steam_genres.slice(0, 2).join(' · ')
                : item.catalog?.genres?.length
                ? item.catalog.genres.slice(0, 2).join(' · ')
                : item.catalog?.year
                ? item.catalog.year
                : 'Добавлено тобой';
            const ach = item.steam_achievements;
            const achPct =
              ach && ach.total > 0 ? Math.min(100, Math.round((ach.unlocked / ach.total) * 100)) : 0;
            const epPct =
              (item.kind === 'series' || item.kind === 'anime') && item.total && item.total > 0
                ? Math.min(100, Math.round((item.progress / item.total) * 100))
                : 0;

            return (
              <View key={item.id} style={styles.card}>
                <MediaPoster item={item} rank={rank} />

                <View style={styles.cardBody}>
                  <View style={{ gap: 5 }}>
                    <Text style={styles.cardTitle} numberOfLines={2}>
                      {item.title}
                    </Text>

                    <Text style={styles.cardGenres} numberOfLines={1}>
                      {genres}
                    </Text>

                    {timeLabel && (
                      <View style={styles.metaRow}>
                        <Ionicons name="time-outline" size={14} color={colors.textSecondary} />
                        <Text style={styles.metaText}>{timeLabel}</Text>
                      </View>
                    )}

                    {/* Prominent inline rating strip OR "Rate this anime" prompt when finished without rating */}
                    {item.rating != null ? (
                      <View style={styles.inlineScorePill}>
                        <Ionicons name="star" size={13} color={colors.gold} />
                        <Text style={styles.inlineScoreText}>
                          {formatRating(item.rating)}
                          <Text style={styles.inlineScoreMax}> / 10</Text>
                        </Text>
                      </View>
                    ) : item.status === 'finished' ? (
                      <Pressable
                        style={styles.ratePromptBtn}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          setRatingTarget(item);
                          setQuickRatingInput('');
                        }}
                      >
                        <Ionicons name="star-outline" size={14} color={colors.accentInk} />
                        <Text style={styles.ratePromptText}>
                          {item.kind === 'anime'
                            ? 'Оцените аниме'
                            : item.kind === 'movie'
                            ? 'Оцените фильм'
                            : item.kind === 'series'
                            ? 'Оцените сериал'
                            : 'Оцените игру'}
                        </Text>
                      </Pressable>
                    ) : null}

                    {/* Steam Achievements Bar */}
                    {ach && ach.total > 0 && (
                      <View style={{ marginTop: 4, gap: 5 }}>
                        <View style={styles.achRow}>
                          <View style={styles.metaRow}>
                            <Ionicons name="trophy-outline" size={13} color={colors.textSecondary} />
                            <Text style={styles.metaSmall}>Достижения</Text>
                          </View>
                          <Text style={styles.achCount}>
                            {ach.unlocked} / {ach.total}
                          </Text>
                        </View>
                        <View style={styles.progressTrack}>
                          <View style={[styles.progressFill, { width: `${achPct}%` }]} />
                        </View>
                      </View>
                    )}

                    {/* Series / Anime episodes bar */}
                    {(item.kind === 'series' || item.kind === 'anime') && (item.total || item.progress > 0 || item.status === 'active') ? (
                      <View style={{ marginTop: 4, gap: 5 }}>
                        <View style={styles.achRow}>
                          <Text style={styles.metaSmall}>Серии</Text>
                          <Text style={styles.achCount}>
                            {item.total ? `${item.progress} / ${item.total}` : `${item.progress} сер.`}
                          </Text>
                        </View>
                        {item.total ? (
                          <View style={styles.progressTrack}>
                            <View style={[styles.progressFill, { width: `${epPct}%` }]} />
                          </View>
                        ) : null}
                      </View>
                    ) : null}

                    {!!item.notes && (
                      <Text style={styles.notesText} numberOfLines={2}>
                        {item.notes}
                      </Text>
                    )}
                  </View>

                  {/* Bottom-right actions (+1 episode for Anime/Series + Edit/Delete) */}
                  <View style={styles.cardFooter}>
                    {(item.kind === 'anime' || item.kind === 'series') &&
                      (item.total == null || item.progress < item.total) && (
                        <Pressable
                          style={[
                            styles.plusOneBtn,
                            incrementingId === item.id && { opacity: 0.5 },
                          ]}
                          disabled={incrementingId !== null}
                          onPress={() => void handlePlusOneEpisode(item)}
                        >
                          <Text style={styles.plusOneText}>
                            {incrementingId === item.id ? '…' : '+1 серия'}
                          </Text>
                        </Pressable>
                      )}
                    <View style={styles.footerIcons}>
                      <Pressable onPress={() => openEdit(item)} hitSlop={10} style={styles.actionIconBtn}>
                        <Ionicons name="pencil-outline" size={17} color={colors.textSecondary} />
                      </Pressable>
                      <Pressable onPress={() => handleDelete(item)} hitSlop={10} style={styles.actionIconBtn}>
                        <Ionicons name="trash-outline" size={17} color={colors.textMuted} />
                      </Pressable>
                    </View>
                  </View>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      {/* Floating Add Button positioned cleanly above the bottom tab bar */}
      <Pressable
        style={[styles.fab, { bottom: Math.max(88, insets.bottom + 62) }]}
        onPress={openAdd}
      >
        <Ionicons name="add" size={20} color={colors.accentInk} />
        <Text style={styles.fabText}>Добавить</Text>
      </Pressable>

      {/* Quick Rating Modal (shown right after finishing 12/12 or tapping "Оцените аниме") */}
      <Modal
        visible={!!ratingTarget}
        transparent
        animationType="fade"
        onRequestClose={() => setRatingTarget(null)}
      >
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Оцените просмотр</Text>
              <Pressable onPress={() => setRatingTarget(null)}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>
            <Text style={styles.rateTargetTitle} numberOfLines={2}>
              {ratingTarget?.title}
            </Text>
            <View style={styles.quickScoresGrid}>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => (
                <Pressable
                  key={num}
                  disabled={savingQuickRating}
                  style={[styles.quickScoreChip, num >= 9 && styles.quickScoreChipHigh]}
                  onPress={() => void handleSaveQuickRating(num)}
                >
                  <Text style={[styles.quickScoreText, num >= 9 && { color: colors.gold }]}>
                    {num}
                  </Text>
                </Pressable>
              ))}
            </View>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <TextInput
                style={[styles.input, { flex: 1 }]}
                keyboardType="decimal-pad"
                placeholder="Или дробная: 8.5"
                placeholderTextColor={colors.textMuted}
                value={quickRatingInput}
                onChangeText={setQuickRatingInput}
              />
              <Pressable
                style={[
                  styles.primaryBtn,
                  { paddingHorizontal: 18 },
                  (!quickRatingInput.trim() || savingQuickRating) && { opacity: 0.5 },
                ]}
                disabled={!quickRatingInput.trim() || savingQuickRating}
                onPress={() => void handleSaveQuickRating()}
              >
                <Text style={styles.primaryBtnText}>
                  {savingQuickRating ? '…' : 'ОК'}
                </Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Add/Edit Media Modal */}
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
            contentContainerStyle={styles.modalScroll}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
          >
            <View style={styles.modalCard}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>
                  {editing ? 'Редактировать' : `Добавить · ${KIND_META[kind].label}`}
                </Text>
                <Pressable onPress={() => setModalOpen(false)}>
                  <Ionicons name="close" size={22} color={colors.textSecondary} />
                </Pressable>
              </View>

              <TextInput
                style={styles.input}
                placeholder="Название"
                placeholderTextColor={colors.textMuted}
                value={title}
                onChangeText={setTitle}
              />

              <CatalogSearchCard
                kind={editing?.kind ?? kind}
                title={title}
                catalog={draftCatalog}
                coverImage={draftCover}
                onSelectCatalog={(info) => {
                  setDraftCatalog(info);
                  if (info.title && !editing) setTitle(info.title);
                  if (info.episodes && !total.trim()) setTotal(String(info.episodes));
                }}
                onSelectCover={(img) => setDraftCover(img)}
              />

              <View style={styles.filterBar}>
                {(['planned', 'active', 'finished'] as MediaStatus[]).map((st) => (
                  <Pressable
                    key={st}
                    onPress={() => setDraftStatus(st)}
                    style={[styles.filterPill, draftStatus === st && styles.filterPillActive]}
                  >
                    <Text style={[styles.filterText, draftStatus === st && styles.filterTextActive]}>
                      {STATUS_LABELS[st]}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Оценка (0–10)</Text>
                  <TextInput
                    style={styles.input}
                    keyboardType="decimal-pad"
                    placeholder="9.5"
                    placeholderTextColor={colors.textMuted}
                    value={rating}
                    onChangeText={setRating}
                  />
                </View>
                {(editing?.kind ?? kind) === 'game' && (
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fieldLabel}>Часы в игре</Text>
                    <TextInput
                      style={styles.input}
                      keyboardType="decimal-pad"
                      placeholder="12.5"
                      placeholderTextColor={colors.textMuted}
                      value={hours}
                      onChangeText={setHours}
                    />
                  </View>
                )}
              </View>

              {((editing?.kind ?? kind) === 'series' || (editing?.kind ?? kind) === 'anime') && (
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fieldLabel}>Просмотрено серий</Text>
                    <TextInput
                      style={styles.input}
                      keyboardType="number-pad"
                      value={progress}
                      onChangeText={setProgress}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fieldLabel}>Всего серий</Text>
                    <TextInput
                      style={styles.input}
                      keyboardType="number-pad"
                      value={total}
                      onChangeText={setTotal}
                    />
                  </View>
                </View>
              )}

              <TextInput
                style={[styles.input, { minHeight: 72, textAlignVertical: 'top' }]}
                placeholder="Заметки…"
                placeholderTextColor={colors.textMuted}
                multiline
                value={notes}
                onChangeText={setNotes}
              />

              <Pressable
                style={[styles.primaryBtn, (!title.trim() || busy) && { opacity: 0.5 }]}
                disabled={!title.trim() || busy}
                onPress={handleSave}
              >
                <Text style={styles.primaryBtnText}>
                  {busy ? 'Сохраняем…' : 'Сохранить'}
                </Text>
              </Pressable>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 14, paddingBottom: 155, gap: 12 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  eyebrow: { fontSize: 10, letterSpacing: 1.2, color: colors.textSecondary, fontWeight: '600' },
  title: { fontSize: 22, fontWeight: '700', color: colors.text, marginTop: 2 },
  energyChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.goldBg,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: radius.md,
  },
  energyChipText: { fontSize: 12, fontWeight: '700', color: colors.gold },
  steamBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.accentBg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  steamBtnText: { fontSize: 12, fontWeight: '700', color: colors.accent },
  kindRow: { flexDirection: 'row', gap: 6 },
  kindBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 9,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  kindBtnActive: { backgroundColor: colors.accentBg, borderColor: colors.accent },
  kindText: { fontSize: 11, color: colors.textSecondary, fontWeight: '600' },
  kindTextActive: { color: colors.accent },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  searchInput: { flex: 1, color: colors.text, fontSize: 14 },
  filterBar: {
    flexDirection: 'row',
    gap: 4,
    backgroundColor: colors.surfaceMuted,
    borderRadius: radius.md,
    padding: 4,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  filterPill: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: radius.sm,
    alignItems: 'center',
  },
  filterPillActive: { backgroundColor: '#2c4736' },
  filterText: { fontSize: 11, color: colors.textSecondary, fontWeight: '600' },
  filterTextActive: { color: colors.text, fontWeight: '700' },
  errorText: { fontSize: 12, color: colors.danger },
  emptyCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 32,
    alignItems: 'center',
    gap: 8,
  },
  mutedText: { fontSize: 12, color: colors.textSecondary },
  card: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
    minHeight: 176,
  },
  posterBox: {
    width: 124,
    minHeight: 176,
    backgroundColor: '#131d17',
    overflow: 'hidden',
    position: 'relative',
    justifyContent: 'center',
    alignItems: 'center',
  },
  posterBackdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    opacity: 0.72,
  },
  posterScrim: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(12, 18, 15, 0.36)',
  },
  posterForeground: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  posterFallback: {
    flex: 1,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#23352a',
  },
  rankBadge: {
    position: 'absolute',
    top: 8,
    left: 8,
    backgroundColor: 'rgba(14, 21, 17, 0.88)',
    borderWidth: 1,
    borderColor: 'rgba(121, 197, 166, 0.45)',
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  rankText: {
    fontSize: 11,
    fontWeight: '800',
    color: colors.accent,
  },
  ratingBadge: {
    position: 'absolute',
    top: 8,
    right: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(14, 21, 17, 0.94)',
    borderWidth: 1.2,
    borderColor: 'rgba(215, 173, 118, 0.75)',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  ratingBadgeText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#fff6e5',
  },
  statusOverlay: {
    position: 'absolute',
    bottom: 8,
    left: 7,
    right: 7,
    backgroundColor: 'rgba(27, 42, 33, 0.92)',
    borderRadius: 9,
    paddingVertical: 5,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  statusOverlayText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#d4e6d8',
  },
  cardBody: {
    flex: 1,
    padding: 13,
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
    lineHeight: 20,
  },
  cardGenres: {
    fontSize: 12,
    color: colors.textSecondary,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  metaText: {
    fontSize: 12,
    color: colors.text,
    fontWeight: '500',
  },
  metaSmall: {
    fontSize: 11,
    color: colors.textSecondary,
  },
  inlineScorePill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.goldBg,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 4,
    marginTop: 2,
  },
  inlineScoreText: {
    fontSize: 14,
    fontWeight: '800',
    color: colors.gold,
  },
  inlineScoreMax: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  ratePromptBtn: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.gold,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 6,
    marginTop: 4,
  },
  ratePromptText: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.accentInk,
  },
  rateTargetTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.accent,
  },
  quickScoresGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  quickScoreChip: {
    width: '18%',
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
  },
  quickScoreChipHigh: {
    backgroundColor: colors.goldBg,
    borderColor: colors.goldBorder,
  },
  quickScoreText: {
    fontSize: 15,
    fontWeight: '800',
    color: colors.text,
  },
  achRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  achCount: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.text,
  },
  progressTrack: {
    height: 4,
    borderRadius: 3,
    backgroundColor: colors.borderSoft,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 3,
    backgroundColor: colors.accent,
  },
  notesText: {
    fontSize: 11,
    color: colors.textMuted,
    marginTop: 2,
  },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    paddingTop: 4,
  },
  footerIcons: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginLeft: 'auto',
  },
  plusOneBtn: {
    backgroundColor: colors.accentBg,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  plusOneText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.accent,
  },
  actionIconBtn: {
    padding: 3,
  },
  fab: {
    position: 'absolute',
    right: 16,
    bottom: 94,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.accent,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 18,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 5 },
  },
  fabText: {
    fontSize: 14,
    fontWeight: '800',
    color: colors.accentInk,
  },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.68)', justifyContent: 'flex-end' },
  modalScroll: { flexGrow: 1, justifyContent: 'flex-end' },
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
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  modalTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  fieldLabel: { fontSize: 11, color: colors.textSecondary, marginBottom: 4 },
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
    paddingVertical: 13,
    alignItems: 'center',
  },
  primaryBtnText: { fontSize: 14, fontWeight: '700', color: colors.accentInk },
});
