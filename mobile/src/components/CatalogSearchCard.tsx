import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { api } from '../api';
import { colors, radius } from '../theme';
import type { CatalogInfo, CatalogPosterOption, MediaKind } from '../types';

type PickerKind = MediaKind | 'book';

interface Props {
  kind: PickerKind;
  title: string;
  author?: string;
  catalog: CatalogInfo | null;
  coverImage: string | null;
  onSelectCatalog: (info: CatalogInfo) => void;
  onSelectCover: (imageUrl: string | null) => void;
}

export const CatalogSearchCard: React.FC<Props> = ({
  kind,
  title,
  author,
  catalog,
  coverImage,
  onSelectCatalog,
  onSelectCover,
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [results, setResults] = useState<CatalogInfo[]>([]);
  const [gameCovers, setGameCovers] = useState<{ title: string; image: string }[]>([]);
  const [seasonOptions, setSeasonOptions] = useState<CatalogInfo[]>([]);
  const [posterOptions, setPosterOptions] = useState<CatalogPosterOption[]>([]);
  const [showDesc, setShowDesc] = useState(false);

  // Reset search results when switching kind
  useEffect(() => {
    setResults([]);
    setGameCovers([]);
    setSeasonOptions([]);
    setPosterOptions([]);
    setError('');
    setStatusNote('');
  }, [kind]);

  const previewUri = coverImage || catalog?.image || null;

  const handleSearch = async () => {
    const q = title.trim();
    if (q.length < 2) {
      setError('Введи название (минимум 2 символа) для поиска.');
      return;
    }
    setBusy(true);
    setError('');
    setStatusNote('');
    setResults([]);
    setGameCovers([]);
    setSeasonOptions([]);
    setPosterOptions([]);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

    try {
      if (kind === 'game') {
        const res = await api.searchGameCovers(q);
        const list = res.results || [];
        setGameCovers(list);
        if (!list.length) setError('Обложки не найдены. Попробуй английское название.');
      } else {
        const res = await api.searchCatalog(kind, q, author);
        const list = res.results || [];
        setResults(list);
        if (!list.length) setError('Ничего не найдено. Попробуй оригинальное название.');
      }
    } catch (e: any) {
      setError(e?.message || 'Ошибка поиска.');
    } finally {
      setBusy(false);
    }
  };

  const handlePickResult = async (item: CatalogInfo) => {
    if (kind === 'game' || !item.external_id) return;
    setBusy(true);
    setError('');
    setStatusNote('');
    setPosterOptions([]);
    Haptics.selectionAsync().catch(() => {});

    let merged = item;
    let needsSeasonChoice = false;
    try {
      const details = await api.getCatalogDetails(kind, item.external_id);
      const {
        season_options: seasons,
        poster_options: posters,
        poster_state: posterState,
        ...rest
      } = details;

      if (seasons && seasons.length > 0) {
        setSeasonOptions(seasons);
        needsSeasonChoice = true;
      }
      if (posterState === 'choose' && posters?.length) {
        setPosterOptions(posters);
        setStatusNote('Можно выбрать альтернативный постер из TMDB:');
      }
      merged = { ...item, ...rest };
    } catch {
      // Keep basic search info if details fail
    } finally {
      setResults([]);
      if (!needsSeasonChoice) {
        setSeasonOptions([]);
        onSelectCatalog(merged);
        if (merged.image) onSelectCover(merged.image);
      }
      setBusy(false);
    }
  };

  const handleFindTmdbPosters = async () => {
    if (!catalog?.external_id || catalog.source !== 'Shikimori') return;
    setBusy(true);
    setError('');
    setStatusNote('');
    setPosterOptions([]);
    try {
      const res = await api.findAnimePosters(catalog.external_id);
      if (res.poster_state === 'matched' && res.image) {
        onSelectCover(res.image);
        setStatusNote('Постер найден в TMDB.');
      } else if (res.poster_state === 'choose' && res.poster_options?.length) {
        setPosterOptions(res.poster_options);
        setStatusNote('Выбери постер из TMDB:');
      } else {
        setStatusNote('В TMDB подходящих постеров не нашлось.');
      }
    } catch (e: any) {
      setError(e?.message || 'Не удалось загрузить постеры TMDB.');
    } finally {
      setBusy(false);
    }
  };

  const tags = catalog
    ? [
        catalog.year,
        catalog.runtime ? `${catalog.runtime} мин` : null,
        catalog.seasons ? `Сезонов: ${catalog.seasons}` : null,
        catalog.episodes ? `${catalog.episodes} сер.` : null,
        catalog.pages ? `${catalog.pages} стр.` : null,
        ...(catalog.genres || []).slice(0, 3),
      ].filter((v): v is string => !!v)
    : [];

  return (
    <View style={styles.box}>
      {/* Compact Preview Header */}
      <View style={styles.previewRow}>
        <View style={styles.thumbWrap}>
          {previewUri ? (
            <>
              <Image
                source={{ uri: previewUri }}
                style={styles.thumbBg}
                resizeMode="cover"
                blurRadius={14}
              />
              <Image source={{ uri: previewUri }} style={styles.thumbFg} resizeMode="contain" />
            </>
          ) : (
            <Ionicons
              name={
                kind === 'book'
                  ? 'book-outline'
                  : kind === 'game'
                  ? 'game-controller-outline'
                  : 'image-outline'
              }
              size={24}
              color={colors.textMuted}
            />
          )}
        </View>

        <View style={styles.previewInfo}>
          <Text style={styles.previewTitle} numberOfLines={2}>
            {catalog?.title || (previewUri ? title || 'Обложка выбрана' : 'Постер и данные')}
          </Text>
          <Text style={styles.previewSub} numberOfLines={2}>
            {kind === 'game'
              ? 'Поиск обложки игры по названию'
              : kind === 'anime'
              ? 'TMDB / Shikimori: постер, серии и описание'
              : kind === 'book'
              ? 'Обложка, автор и страницы из каталога'
              : 'TMDB: постер, год, жанры и описание'}
          </Text>

          <View style={styles.btnRow}>
            <Pressable
              style={[styles.searchBtn, busy && { opacity: 0.6 }]}
              disabled={busy}
              onPress={handleSearch}
            >
              {busy ? (
                <ActivityIndicator size="small" color={colors.accentInk} />
              ) : (
                <Ionicons name="search" size={14} color={colors.accentInk} />
              )}
              <Text style={styles.searchBtnText}>
                {busy ? 'Ищем…' : 'Найти картинку'}
              </Text>
            </Pressable>

            {previewUri && (
              <Pressable
                style={styles.clearBtn}
                disabled={busy}
                onPress={() => onSelectCover(null)}
                hitSlop={6}
              >
                <Ionicons name="trash-outline" size={14} color={colors.textSecondary} />
              </Pressable>
            )}
          </View>
        </View>
      </View>

      {/* Shikimori -> TMDB poster button */}
      {kind === 'anime' && catalog?.source === 'Shikimori' && (
        <Pressable
          style={styles.altBtn}
          disabled={busy}
          onPress={handleFindTmdbPosters}
        >
          <Ionicons name="images-outline" size={14} color={colors.accent} />
          <Text style={styles.altBtnText}>Найти другой постер в TMDB</Text>
        </Pressable>
      )}

      {!!error && <Text style={styles.errorText}>{error}</Text>}
      {!!statusNote && <Text style={styles.noteText}>{statusNote}</Text>}

      {/* Horizontal Carousel: Catalog Search Results */}
      {results.length > 0 && (
        <View style={{ gap: 6 }}>
          <Text style={styles.carouselLabel}>Выбери вариант (свайпай влево):</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 8 }}
          >
            {results.map((item) => (
              <Pressable
                key={item.external_id || item.title}
                style={styles.resultCard}
                onPress={() => void handlePickResult(item)}
              >
                <View style={styles.resultPosterBox}>
                  {item.image ? (
                    <Image
                      source={{ uri: item.image }}
                      style={styles.resultPoster}
                      resizeMode="cover"
                    />
                  ) : (
                    <Ionicons name="image-outline" size={22} color={colors.textMuted} />
                  )}
                </View>
                <Text style={styles.resultTitle} numberOfLines={2}>
                  {item.title}
                </Text>
                <Text style={styles.resultMeta} numberOfLines={1}>
                  {[item.year, item.episodes ? `${item.episodes} сер.` : null, item.source]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Horizontal Carousel: Season Selector */}
      {seasonOptions.length > 0 && (
        <View style={{ gap: 6 }}>
          <Text style={styles.carouselLabel}>Выбери сезон (подтянутся серии):</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 8 }}
          >
            {seasonOptions.map((season) => (
              <Pressable
                key={season.external_id || season.title}
                style={styles.resultCard}
                onPress={() => void handlePickResult(season)}
              >
                <View style={styles.resultPosterBox}>
                  {season.image ? (
                    <Image
                      source={{ uri: season.image }}
                      style={styles.resultPoster}
                      resizeMode="cover"
                    />
                  ) : (
                    <Ionicons name="sparkles-outline" size={22} color={colors.accent} />
                  )}
                </View>
                <Text style={styles.resultTitle} numberOfLines={2}>
                  {season.title}
                </Text>
                <Text style={styles.resultMeta} numberOfLines={1}>
                  {season.episodes ? `${season.episodes} сер.` : season.year || 'Сезон'}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Horizontal Carousel: Game Covers */}
      {gameCovers.length > 0 && (
        <View style={{ gap: 6 }}>
          <Text style={styles.carouselLabel}>Выбери обложку:</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 8 }}
          >
            {gameCovers.map((cov, idx) => (
              <Pressable
                key={`${cov.image}-${idx}`}
                style={styles.resultCard}
                onPress={() => {
                  onSelectCover(cov.image);
                  setGameCovers([]);
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
                }}
              >
                <View style={styles.resultPosterBox}>
                  <Image
                    source={{ uri: cov.image }}
                    style={styles.resultPoster}
                    resizeMode="cover"
                  />
                </View>
                <Text style={styles.resultTitle} numberOfLines={2}>
                  {cov.title}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Horizontal Carousel: Alternative TMDB Posters */}
      {posterOptions.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: 8 }}
        >
          {posterOptions.map((opt) => (
            <Pressable
              key={String(opt.id)}
              style={styles.resultCard}
              onPress={() => {
                onSelectCover(opt.image);
                setPosterOptions([]);
                setStatusNote('Постер обновлён.');
              }}
            >
              <View style={styles.resultPosterBox}>
                <Image source={{ uri: opt.image }} style={styles.resultPoster} resizeMode="cover" />
              </View>
              <Text style={styles.resultTitle} numberOfLines={2}>
                {opt.title}
              </Text>
              <Text style={styles.resultMeta} numberOfLines={1}>
                {opt.year || 'TMDB'}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      {/* Clean Selected Metadata Tags + Collapsible Description */}
      {tags.length > 0 && (
        <View style={styles.tagsWrap}>
          {tags.map((tag, i) => (
            <View key={`${tag}-${i}`} style={styles.tagPill}>
              <Text style={styles.tagText}>{tag}</Text>
            </View>
          ))}
          {catalog?.source && (
            <View style={[styles.tagPill, { backgroundColor: colors.bg }]}>
              <Text style={[styles.tagText, { color: colors.textMuted }]}>{catalog.source}</Text>
            </View>
          )}
        </View>
      )}

      {!!catalog?.description && (
        <View>
          <Pressable
            style={styles.descToggle}
            onPress={() => setShowDesc((v) => !v)}
          >
            <Ionicons
              name={showDesc ? 'chevron-down' : 'chevron-forward'}
              size={13}
              color={colors.accent}
            />
            <Text style={styles.descToggleText}>
              {showDesc ? 'Скрыть описание' : 'Показать описание'}
            </Text>
          </Pressable>
          {showDesc && <Text style={styles.descText}>{catalog.description}</Text>}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  box: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 10,
  },
  previewRow: {
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
  },
  thumbWrap: {
    width: 62,
    height: 90,
    borderRadius: 11,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  thumbBg: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    opacity: 0.65,
  },
  thumbFg: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  previewInfo: {
    flex: 1,
    gap: 5,
  },
  previewTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.text,
  },
  previewSub: {
    fontSize: 11,
    color: colors.textMuted,
    lineHeight: 15,
  },
  btnRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 3,
  },
  searchBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.accent,
    borderRadius: radius.sm,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  searchBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.accentInk,
  },
  clearBtn: {
    width: 34,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  altBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: radius.sm,
    backgroundColor: colors.accentBg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  altBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.accent,
  },
  carouselLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  resultCard: {
    width: 96,
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 6,
    gap: 5,
  },
  resultPosterBox: {
    width: '100%',
    height: 116,
    borderRadius: 8,
    backgroundColor: colors.bg,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  resultPoster: {
    width: '100%',
    height: '100%',
  },
  resultTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.text,
    lineHeight: 14,
  },
  resultMeta: {
    fontSize: 10,
    color: colors.textMuted,
  },
  tagsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
  },
  tagPill: {
    backgroundColor: colors.accentBg,
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  tagText: {
    fontSize: 10,
    fontWeight: '600',
    color: colors.accent,
  },
  descToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
  },
  descToggleText: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.accent,
  },
  descText: {
    fontSize: 11,
    color: colors.textSecondary,
    lineHeight: 16,
    marginTop: 4,
  },
  errorText: {
    fontSize: 11,
    color: colors.danger,
  },
  noteText: {
    fontSize: 11,
    color: colors.accent,
  },
});
