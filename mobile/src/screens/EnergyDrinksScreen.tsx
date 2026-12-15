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
import { api } from '../api';
import { readJson, writeJson } from '../storage';
import { colors, radius } from '../theme';
import type { EnergyDrink, EnergySearchResult } from '../types';

interface Props {
  onBack: () => void;
}

export const EnergyDrinksScreen: React.FC<Props> = ({ onBack }) => {
  const [items, setItems] = useState<EnergyDrink[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<EnergyDrink | null>(null);
  const [title, setTitle] = useState('');
  const [rating, setRating] = useState('');
  const [notes, setNotes] = useState('');
  const [image, setImage] = useState<string | null>(null);
  const [imageSource, setImageSource] = useState<EnergyDrink['image_source']>(null);
  const [imagePage, setImagePage] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<EnergySearchResult[]>([]);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setRefreshing(true);
    setError('');
    try {
      const res = await api.getEnergyDrinks();
      setItems(res.items || []);
      await writeJson('energy', res.items || []);
    } catch (e: any) {
      setError(e?.message || 'Не удалось загрузить коллекцию.');
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void readJson<EnergyDrink[]>('energy', []).then((cached) => {
      if (cached.length) setItems(cached);
    });
    void load();
  }, []);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...items]
      .filter((item) => !q || item.title.toLowerCase().includes(q))
      .sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || a.title.localeCompare(b.title, 'ru'));
  }, [items, query]);

  const openAdd = () => {
    setEditing(null);
    setTitle('');
    setRating('');
    setNotes('');
    setImage(null);
    setImageSource(null);
    setImagePage(null);
    setResults([]);
    setModalOpen(true);
  };

  const openEdit = (drink: EnergyDrink) => {
    setEditing(drink);
    setTitle(drink.title);
    setRating(drink.rating != null ? String(drink.rating) : '');
    setNotes(drink.notes || '');
    setImage(drink.image);
    setImageSource(drink.image_source ?? null);
    setImagePage(drink.image_page ?? null);
    setResults([]);
    setModalOpen(true);
  };

  const searchImages = async () => {
    if (title.trim().length < 2 || searching) return;
    setSearching(true);
    setResults([]);
    try {
      const res = await api.searchEnergyDrinkImages(title.trim());
      setResults(res.results || []);
      if (!res.results?.length) {
        Alert.alert('Картинки не найдены', 'Попробуй указать бренд и вкус, например Monster Mango Loco.');
      }
    } catch (e: any) {
      Alert.alert('Ошибка поиска', e?.message || 'Не удалось найти картинку.');
    } finally {
      setSearching(false);
    }
  };

  const handleSave = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      const parsedRating = rating.trim() ? parseFloat(rating.replace(',', '.')) : null;
      const payload: Omit<EnergyDrink, 'id'> = {
        title: title.trim(),
        rating:
          parsedRating != null && Number.isFinite(parsedRating)
            ? Math.min(10, Math.max(0, parsedRating))
            : null,
        notes: notes.trim(),
        image,
        image_source: imageSource,
        image_page: imagePage,
      };
      const res = editing
        ? await api.updateEnergyDrink(editing.id, payload)
        : await api.createEnergyDrink(payload);
      setItems(res.items || []);
      await writeJson('energy', res.items || []);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setModalOpen(false);
    } catch (e: any) {
      Alert.alert('Ошибка сохранения', e?.message || 'Не удалось сохранить.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = (drink: EnergyDrink) => {
    Alert.alert('Удалить энергетик?', `«${drink.title}» исчезнет из коллекции.`, [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Удалить',
        style: 'destructive',
        onPress: async () => {
          try {
            const res = await api.deleteEnergyDrink(drink.id);
            setItems(res.items || []);
            await writeJson('energy', res.items || []);
          } catch (e: any) {
            Alert.alert('Ошибка', e?.message || 'Не удалось удалить.');
          }
        },
      },
    ]);
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={load} tintColor={colors.accent} />
      }
    >
      <Pressable style={styles.backBtn} onPress={onBack}>
        <Ionicons name="arrow-back" size={16} color={colors.accent} />
        <Text style={styles.backText}>К играм и фильмам</Text>
      </Pressable>

      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.eyebrow}>ЛИЧНАЯ КОЛЛЕКЦИЯ ВКУСОВ</Text>
          <Text style={styles.title}>Энергетики</Text>
          <Text style={styles.mutedText}>{items.length} в коллекции</Text>
        </View>
        <Pressable style={styles.addBtn} onPress={openAdd}>
          <Ionicons name="add" size={18} color={colors.accentInk} />
          <Text style={styles.addBtnText}>Добавить</Text>
        </Pressable>
      </View>

      <View style={styles.searchWrap}>
        <Ionicons name="search" size={16} color={colors.textMuted} />
        <TextInput
          style={styles.searchInput}
          placeholder="Найти в коллекции…"
          placeholderTextColor={colors.textMuted}
          value={query}
          onChangeText={setQuery}
        />
      </View>

      {!!error && <Text style={styles.errorText}>{error}</Text>}

      {visible.length === 0 ? (
        <View style={styles.emptyCard}>
          <Ionicons name="flash-outline" size={32} color={colors.accent} />
          <Text style={styles.mutedText}>
            {items.length ? 'Ничего не найдено' : 'Добавь свой первый энергетик'}
          </Text>
        </View>
      ) : (
        visible.map((item) => (
          <View key={item.id} style={styles.card}>
            {item.image ? (
              <Image source={{ uri: item.image }} style={styles.art} resizeMode="contain" />
            ) : (
              <View style={styles.artFallback}>
                <Ionicons name="flash" size={26} color={colors.accent} />
              </View>
            )}
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{item.title}</Text>
              <Text style={styles.scoreText}>
                {item.rating == null ? 'Без оценки' : `★ ${item.rating} / 10`}
              </Text>
              {!!item.notes && (
                <Text style={styles.notesText} numberOfLines={3}>
                  {item.notes}
                </Text>
              )}
            </View>
            <View style={styles.actionsCol}>
              <Pressable onPress={() => openEdit(item)} hitSlop={8}>
                <Ionicons name="pencil-outline" size={17} color={colors.textSecondary} />
              </Pressable>
              <Pressable onPress={() => handleDelete(item)} hitSlop={8}>
                <Ionicons name="trash-outline" size={17} color={colors.textMuted} />
              </Pressable>
            </View>
          </View>
        ))
      )}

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
                  {editing ? 'Редактировать энергетик' : 'Новый энергетик'}
                </Text>
                <Pressable onPress={() => setModalOpen(false)}>
                  <Ionicons name="close" size={22} color={colors.textSecondary} />
                </Pressable>
              </View>

              <TextInput
                style={styles.input}
                placeholder="Название (напр. Monster Mango Loco)"
                placeholderTextColor={colors.textMuted}
                value={title}
                onChangeText={setTitle}
              />

              <View style={styles.previewRow}>
                {image ? (
                  <Image source={{ uri: image }} style={styles.previewArt} resizeMode="contain" />
                ) : (
                  <View style={styles.previewArt}>
                    <Ionicons name="flash-outline" size={28} color={colors.accent} />
                  </View>
                )}
                <Pressable
                  style={[styles.searchImgBtn, searching && { opacity: 0.6 }]}
                  onPress={searchImages}
                  disabled={searching}
                >
                  {searching ? (
                    <ActivityIndicator size="small" color={colors.accent} />
                  ) : (
                    <Ionicons name="search" size={16} color={colors.accent} />
                  )}
                  <Text style={styles.searchImgText}>
                    {searching ? 'Ищем…' : 'Найти картинку'}
                  </Text>
                </Pressable>
              </View>

              {results.length > 0 && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 4 }}>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    {results.map((r) => (
                      <Pressable
                        key={r.id}
                        style={styles.resultThumb}
                        onPress={() => {
                          setImage(r.image);
                          setImageSource(r.source || 'Serper');
                          setImagePage(r.image_page || null);
                          setResults([]);
                        }}
                      >
                        <Image source={{ uri: r.image }} style={styles.resultImg} resizeMode="contain" />
                        <Text style={styles.resultTitle} numberOfLines={2}>
                          {r.title}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </ScrollView>
              )}

              <TextInput
                style={styles.input}
                placeholder="Оценка от 0 до 10 (напр. 8.5)"
                placeholderTextColor={colors.textMuted}
                keyboardType="decimal-pad"
                value={rating}
                onChangeText={setRating}
              />

              <TextInput
                style={[styles.input, { minHeight: 72, textAlignVertical: 'top' }]}
                placeholder="Вкус, сладость, послевкусие…"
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
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 14, paddingBottom: 110, gap: 12 },
  backBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingVertical: 4 },
  backText: { fontSize: 13, color: colors.accent, fontWeight: '600' },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  eyebrow: { fontSize: 10, letterSpacing: 1.2, color: colors.textSecondary, fontWeight: '600' },
  title: { fontSize: 22, fontWeight: '700', color: colors.text, marginTop: 2 },
  mutedText: { fontSize: 12, color: colors.textSecondary },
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
  card: {
    flexDirection: 'row',
    gap: 12,
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    alignItems: 'center',
  },
  art: { width: 58, height: 74, borderRadius: 10, backgroundColor: colors.surfaceMuted },
  artFallback: {
    width: 58,
    height: 74,
    borderRadius: 10,
    backgroundColor: colors.accentBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  scoreText: { fontSize: 12, color: colors.gold, fontWeight: '700', marginTop: 4 },
  notesText: { fontSize: 12, color: colors.textSecondary, marginTop: 4 },
  actionsCol: { gap: 14, paddingLeft: 4 },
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
  previewRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  previewArt: {
    width: 64,
    height: 64,
    borderRadius: 12,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchImgBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    borderRadius: radius.md,
    backgroundColor: colors.accentBg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  searchImgText: { fontSize: 13, fontWeight: '600', color: colors.accent },
  resultThumb: {
    width: 96,
    backgroundColor: colors.bg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 6,
    alignItems: 'center',
    gap: 4,
  },
  resultImg: { width: 72, height: 64 },
  resultTitle: { fontSize: 10, color: colors.textSecondary, textAlign: 'center' },
  primaryBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.md,
    paddingVertical: 13,
    alignItems: 'center',
  },
  primaryBtnText: { fontSize: 14, fontWeight: '700', color: colors.accentInk },
});
