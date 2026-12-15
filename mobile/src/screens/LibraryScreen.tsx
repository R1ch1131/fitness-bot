import React, { useMemo, useState } from 'react';
import {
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
import { colors, radius } from '../theme';
import type { BookItem, BooksResponse, CatalogInfo } from '../types';
import { CatalogSearchCard } from '../components/CatalogSearchCard';

const BOOK_CATEGORIES = [
  'Саморазвитие',
  'Продуктивность',
  'Спорт / Биохакинг',
  'IT / Код',
  'Психология',
  'Бизнес / Финансы',
  'Художественная',
];

const STATUS_LABELS: Record<'reading' | 'finished' | 'planned', string> = {
  reading: 'Читаю',
  finished: 'Прочитано',
  planned: 'В планах',
};

interface Props {
  data: BooksResponse | null;
  refreshing: boolean;
  onRefresh: () => void;
  onAddBook: (payload: {
    title: string;
    author: string;
    category: string;
    total_pages: number;
    current_page?: number;
    status: 'reading' | 'finished' | 'planned';
    rating?: number;
    notes?: string;
    cover_image?: string | null;
    catalog?: CatalogInfo | null;
  }) => Promise<void>;
  onUpdateBook: (bookId: string, updates: Partial<BookItem>) => Promise<void>;
  onRecordProgress: (bookId: string, pagesRead: number) => Promise<void>;
  onDeleteBook: (bookId: string) => Promise<void>;
}

export const LibraryScreen: React.FC<Props> = ({
  data,
  refreshing,
  onRefresh,
  onAddBook,
  onUpdateBook,
  onRecordProgress,
  onDeleteBook,
}) => {
  const [filter, setFilter] = useState<'all' | 'reading' | 'finished' | 'planned'>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<BookItem | null>(null);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [category, setCategory] = useState('Саморазвитие');
  const [totalPages, setTotalPages] = useState('300');
  const [currentPage, setCurrentPage] = useState('0');
  const [status, setStatus] = useState<'reading' | 'finished' | 'planned'>('reading');
  const [rating, setRating] = useState('8.5');
  const [notes, setNotes] = useState('');
  const [draftCover, setDraftCover] = useState<string | null>(null);
  const [draftCatalog, setDraftCatalog] = useState<CatalogInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [customPagesTarget, setCustomPagesTarget] = useState<BookItem | null>(null);
  const [customPagesValue, setCustomPagesValue] = useState('15');

  const books = data?.books || [];
  const stats = data?.stats || {
    total: 0,
    finished: 0,
    reading: 0,
    planned: 0,
    total_pages_read: 0,
  };

  const filtered = useMemo(() => {
    const priority: Record<string, number> = { reading: 0, finished: 1, planned: 2 };
    return [...books]
      .filter((b) => filter === 'all' || b.status === filter)
      .sort((a, b) => {
        const diff = (priority[a.status] ?? 9) - (priority[b.status] ?? 9);
        if (diff !== 0) return diff;
        return (b.finished_date || b.created_at || '').localeCompare(
          a.finished_date || a.created_at || ''
        );
      });
  }, [books, filter]);

  const openAdd = () => {
    setEditing(null);
    setTitle('');
    setAuthor('');
    setCategory('Саморазвитие');
    setTotalPages('300');
    setCurrentPage('0');
    setStatus('reading');
    setRating('8.5');
    setNotes('');
    setDraftCover(null);
    setDraftCatalog(null);
    setModalOpen(true);
  };

  const openEdit = (book: BookItem) => {
    setEditing(book);
    setTitle(book.title);
    setAuthor(book.author);
    setCategory(book.category || 'Саморазвитие');
    setTotalPages(String(book.total_pages || 300));
    setCurrentPage(String(book.current_page || 0));
    setStatus(book.status);
    setRating(book.rating != null ? String(book.rating) : '8.5');
    setNotes(book.notes || '');
    setDraftCover(book.cover_image ?? null);
    setDraftCatalog(book.catalog ?? null);
    setModalOpen(true);
  };

  const handleSave = async () => {
    if (!title.trim() || !author.trim() || busy) return;
    setBusy(true);
    try {
      const tot = Math.max(1, parseInt(totalPages, 10) || 300);
      const cur = status === 'finished' ? tot : Math.max(0, parseInt(currentPage, 10) || 0);
      const parsedRating = parseFloat(rating.replace(',', '.'));
      const payload = {
        title: title.trim(),
        author: author.trim(),
        category,
        total_pages: tot,
        current_page: cur,
        status,
        rating:
          status === 'finished' && Number.isFinite(parsedRating)
            ? Math.min(10, Math.max(0, parsedRating))
            : undefined,
        notes: notes.trim() || undefined,
        cover_image: draftCover,
        catalog: draftCatalog,
      };
      if (editing) {
        await onUpdateBook(editing.id, payload);
      } else {
        await onAddBook(payload);
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setModalOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const handleQuickPages = async (book: BookItem, delta: number) => {
    if (busy || delta <= 0) return;
    setBusy(true);
    try {
      await onRecordProgress(book.id, delta);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = (book: BookItem) => {
    Alert.alert('Удалить книгу?', `«${book.title}» будет удалена из библиотеки.`, [
      { text: 'Отмена', style: 'cancel' },
      { text: 'Удалить', style: 'destructive', onPress: () => void onDeleteBook(book.id) },
    ]);
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />
      }
    >
      {/* Header Stats */}
      <View style={styles.heroCard}>
        <View style={styles.heroTop}>
          <View>
            <Text style={styles.eyebrow}>БИБЛИОТЕКА</Text>
            <Text style={styles.heroTitle}>Книги и чтение</Text>
          </View>
          <Pressable style={styles.addBtn} onPress={openAdd}>
            <Ionicons name="add" size={18} color={colors.accentInk} />
            <Text style={styles.addBtnText}>Книга</Text>
          </Pressable>
        </View>
        <View style={styles.statsGrid}>
          <View style={styles.statBox}>
            <Text style={styles.statVal}>{stats.reading}</Text>
            <Text style={styles.statLbl}>Читаю</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statVal}>{stats.finished}</Text>
            <Text style={styles.statLbl}>Прочитано</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statVal}>{stats.total_pages_read}</Text>
            <Text style={styles.statLbl}>Страниц</Text>
          </View>
        </View>
      </View>

      {/* Filters */}
      <View style={styles.filterRow}>
        {(['all', 'reading', 'finished', 'planned'] as const).map((f) => {
          const active = filter === f;
          const label = f === 'all' ? 'Все' : STATUS_LABELS[f];
          return (
            <Pressable
              key={f}
              onPress={() => setFilter(f)}
              style={[styles.filterPill, active && styles.filterPillActive]}
            >
              <Text style={[styles.filterText, active && styles.filterTextActive]}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {filtered.length === 0 ? (
        <View style={styles.emptyCard}>
          <Ionicons name="book-outline" size={32} color={colors.textMuted} />
          <Text style={styles.emptyText}>В этой категории пока пусто</Text>
        </View>
      ) : (
        filtered.map((book) => {
          const total = book.total_pages || 0;
          const cur = book.current_page || 0;
          const pct = total > 0 ? Math.min(100, Math.round((cur / total) * 100)) : 0;
          const coverUri = book.cover_image || book.catalog?.image || null;
          return (
            <View key={book.id} style={styles.bookCard}>
              <View style={styles.bookRow}>
                <View style={styles.coverWrap}>
                  {coverUri ? (
                    <>
                      <Image source={{ uri: coverUri }} style={styles.coverBackdrop} resizeMode="cover" blurRadius={14} />
                      <Image source={{ uri: coverUri }} style={styles.cover} resizeMode="contain" />
                    </>
                  ) : (
                    <View style={styles.coverFallback}>
                      <Ionicons name="book" size={24} color={colors.accent} />
                    </View>
                  )}
                  {book.rating != null && (
                    <View style={styles.coverRatingBadge}>
                      <Ionicons name="star" size={11} color={colors.gold} />
                      <Text style={styles.coverRatingText}>
                        {Number.isInteger(book.rating) ? book.rating : book.rating.toFixed(1)}
                      </Text>
                    </View>
                  )}
                </View>
                <View style={{ flex: 1 }}>
                  <View style={styles.bookTitleRow}>
                    <Text style={styles.bookTitle} numberOfLines={2}>
                      {book.title}
                    </Text>
                    <View style={styles.bookActions}>
                      <Pressable onPress={() => openEdit(book)} hitSlop={8}>
                        <Ionicons name="pencil-outline" size={16} color={colors.textSecondary} />
                      </Pressable>
                      <Pressable onPress={() => handleDelete(book)} hitSlop={8}>
                        <Ionicons name="trash-outline" size={16} color={colors.textMuted} />
                      </Pressable>
                    </View>
                  </View>
                  <Text style={styles.bookAuthor}>{book.author}</Text>
                  <View style={styles.tagsRow}>
                    <View style={styles.tag}>
                      <Text style={styles.tagText}>{STATUS_LABELS[book.status]}</Text>
                    </View>
                    {book.rating != null && (
                      <View style={[styles.tag, { backgroundColor: colors.goldBg }]}>
                        <Text style={[styles.tagText, { color: colors.gold }]}>
                          ★ {book.rating}
                        </Text>
                      </View>
                    )}
                  </View>
                </View>
              </View>

              {total > 0 && (
                <View style={{ marginTop: 10 }}>
                  <View style={styles.progressHeader}>
                    <Text style={styles.progressText}>
                      {cur} / {total} стр.
                    </Text>
                    <Text style={styles.progressPct}>{pct}%</Text>
                  </View>
                  <View style={styles.progressTrack}>
                    <View style={[styles.progressFill, { width: `${pct}%` }]} />
                  </View>
                </View>
              )}

              {book.status === 'reading' && (
                <View style={styles.quickRow}>
                  {[10, 20, 30].map((p) => (
                    <Pressable
                      key={p}
                      disabled={busy}
                      onPress={() => void handleQuickPages(book, p)}
                      style={styles.quickBtn}
                    >
                      <Text style={styles.quickBtnText}>+{p} стр.</Text>
                    </Pressable>
                  ))}
                  <Pressable
                    disabled={busy}
                    onPress={() => {
                      setCustomPagesTarget(book);
                      setCustomPagesValue('15');
                    }}
                    style={[styles.quickBtn, { borderColor: colors.accent }]}
                  >
                    <Text style={[styles.quickBtnText, { color: colors.accent }]}>Свои…</Text>
                  </Pressable>
                </View>
              )}
            </View>
          );
        })
      )}

      {/* Custom Pages Modal */}
      <Modal
        visible={!!customPagesTarget}
        transparent
        animationType="fade"
        onRequestClose={() => setCustomPagesTarget(null)}
      >
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Сколько страниц прочитано?</Text>
            <Text style={styles.mutedText}>{customPagesTarget?.title}</Text>
            <TextInput
              style={styles.input}
              keyboardType="number-pad"
              value={customPagesValue}
              onChangeText={setCustomPagesValue}
              autoFocus
            />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Pressable
                style={[styles.secondaryBtn, { flex: 1 }]}
                onPress={() => setCustomPagesTarget(null)}
              >
                <Text style={styles.secondaryBtnText}>Отмена</Text>
              </Pressable>
              <Pressable
                style={[styles.primaryBtn, { flex: 1 }]}
                onPress={async () => {
                  const n = parseInt(customPagesValue, 10);
                  if (customPagesTarget && n > 0) {
                    const target = customPagesTarget;
                    setCustomPagesTarget(null);
                    await handleQuickPages(target, n);
                  }
                }}
              >
                <Text style={styles.primaryBtnText}>Записать</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Add/Edit Book Modal */}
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
                  {editing ? 'Редактировать книгу' : 'Новая книга'}
                </Text>
                <Pressable onPress={() => setModalOpen(false)}>
                  <Ionicons name="close" size={22} color={colors.textSecondary} />
                </Pressable>
              </View>

              <TextInput
                style={styles.input}
                placeholder="Название книги"
                placeholderTextColor={colors.textMuted}
                value={title}
                onChangeText={setTitle}
              />
              <TextInput
                style={styles.input}
                placeholder="Автор"
                placeholderTextColor={colors.textMuted}
                value={author}
                onChangeText={setAuthor}
              />

              <CatalogSearchCard
                kind="book"
                title={title}
                author={author}
                catalog={draftCatalog}
                coverImage={draftCover}
                onSelectCatalog={(info) => {
                  setDraftCatalog(info);
                  if (info.title && !editing) setTitle(info.title);
                  if (info.author && !author.trim()) setAuthor(info.author);
                  if (info.pages && info.pages > 0) setTotalPages(String(info.pages));
                }}
                onSelectCover={(img) => setDraftCover(img)}
              />

              <View style={styles.filterRow}>
                {(['reading', 'finished', 'planned'] as const).map((st) => (
                  <Pressable
                    key={st}
                    onPress={() => setStatus(st)}
                    style={[styles.filterPill, status === st && styles.filterPillActive]}
                  >
                    <Text style={[styles.filterText, status === st && styles.filterTextActive]}>
                      {STATUS_LABELS[st]}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Всего стр.</Text>
                  <TextInput
                    style={styles.input}
                    keyboardType="number-pad"
                    value={totalPages}
                    onChangeText={setTotalPages}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Текущая стр.</Text>
                  <TextInput
                    style={styles.input}
                    keyboardType="number-pad"
                    value={currentPage}
                    onChangeText={setCurrentPage}
                  />
                </View>
              </View>

              {status === 'finished' && (
                <View>
                  <Text style={styles.fieldLabel}>Оценка (0–10)</Text>
                  <TextInput
                    style={styles.input}
                    keyboardType="decimal-pad"
                    value={rating}
                    onChangeText={setRating}
                  />
                </View>
              )}

              <View style={styles.catsWrap}>
                {BOOK_CATEGORIES.map((c) => (
                  <Pressable
                    key={c}
                    onPress={() => setCategory(c)}
                    style={[styles.catChip, category === c && styles.catChipActive]}
                  >
                    <Text style={[styles.catChipText, category === c && styles.catChipTextActive]}>
                      {c}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <TextInput
                style={[styles.input, { minHeight: 72, textAlignVertical: 'top' }]}
                placeholder="Заметки…"
                placeholderTextColor={colors.textMuted}
                value={notes}
                onChangeText={setNotes}
                multiline
              />

              <Pressable
                style={[styles.primaryBtn, (!title.trim() || !author.trim() || busy) && { opacity: 0.5 }]}
                disabled={!title.trim() || !author.trim() || busy}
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
  heroCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    gap: 14,
  },
  heroTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  eyebrow: { fontSize: 10, letterSpacing: 1.2, color: colors.textSecondary, fontWeight: '600' },
  heroTitle: { fontSize: 22, fontWeight: '700', color: colors.text, marginTop: 2 },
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
  statsGrid: { flexDirection: 'row', gap: 8 },
  statBox: {
    flex: 1,
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    padding: 10,
    alignItems: 'center',
  },
  statVal: { fontSize: 18, fontWeight: '700', color: colors.text },
  statLbl: { fontSize: 11, color: colors.textMuted, marginTop: 2 },
  filterRow: { flexDirection: 'row', gap: 6 },
  filterPill: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    alignItems: 'center',
  },
  filterPillActive: { backgroundColor: colors.accentBg, borderColor: colors.accent },
  filterText: { fontSize: 12, color: colors.textSecondary, fontWeight: '600' },
  filterTextActive: { color: colors.accent },
  emptyCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 32,
    alignItems: 'center',
    gap: 8,
  },
  emptyText: { fontSize: 13, color: colors.textSecondary },
  bookCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
  },
  bookRow: { flexDirection: 'row', gap: 12 },
  coverWrap: {
    width: 72,
    height: 104,
    borderRadius: 12,
    backgroundColor: '#131d17',
    overflow: 'hidden',
    position: 'relative',
  },
  coverBackdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, width: '100%', height: '100%', opacity: 0.55 },
  cover: { width: '100%', height: '100%' },
  coverFallback: {
    width: '100%',
    height: '100%',
    backgroundColor: colors.accentBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coverRatingBadge: {
    position: 'absolute',
    top: 5,
    right: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(14, 21, 17, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(215, 173, 118, 0.75)',
    borderRadius: 8,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  coverRatingText: { fontSize: 11, fontWeight: '800', color: '#fff6e5' },
  bookTitleRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  bookTitle: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.text },
  bookActions: { flexDirection: 'row', gap: 12 },
  bookAuthor: { fontSize: 12, color: colors.textSecondary, marginTop: 3 },
  tagsRow: { flexDirection: 'row', gap: 6, marginTop: 8 },
  tag: {
    backgroundColor: colors.accentBg,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  tagText: { fontSize: 11, color: colors.accent, fontWeight: '600' },
  progressHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  progressText: { fontSize: 11, color: colors.textSecondary },
  progressPct: { fontSize: 11, color: colors.accent, fontWeight: '700' },
  progressTrack: {
    height: 5,
    borderRadius: 4,
    backgroundColor: colors.borderSoft,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', backgroundColor: colors.accent, borderRadius: 4 },
  quickRow: { flexDirection: 'row', gap: 6, marginTop: 10 },
  quickBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
  },
  quickBtnText: { fontSize: 12, color: colors.text, fontWeight: '600' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.68)',
    justifyContent: 'flex-end',
  },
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
  mutedText: { fontSize: 12, color: colors.textSecondary },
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
  catsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  catChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  catChipActive: { backgroundColor: colors.accentBg, borderColor: colors.accent },
  catChipText: { fontSize: 11, color: colors.textSecondary },
  catChipTextActive: { color: colors.accent, fontWeight: '700' },
  primaryBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.md,
    paddingVertical: 13,
    alignItems: 'center',
  },
  primaryBtnText: { fontSize: 14, fontWeight: '700', color: colors.accentInk },
  secondaryBtn: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 13,
    alignItems: 'center',
  },
  secondaryBtnText: { fontSize: 14, fontWeight: '600', color: colors.textSecondary },
});
