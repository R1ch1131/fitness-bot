import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { api } from '../api';
import { readJson, writeJson } from '../storage';
import { colors, radius } from '../theme';
import type { ChatMessage } from '../types';

const DEFAULT_GREETING: ChatMessage = {
  id: 'welcome-1',
  sender: 'coach',
  text: 'Привет, бро! 💪 Я твой персональный AI-тренер и нутрициолог. Вижу твои тренировки в Hevy и рацион в YAZIO. Спрашивай что угодно!',
  timestamp: 'Сейчас',
};

const QUICK_PROMPTS = [
  '🍲 Добавить своё блюдо в YAZIO',
  '🍳 Что съесть на ужин (400 ккал)?',
  '🥗 Разбери рацион за сегодня',
  '🏋️ Какая тренировка следующая?',
  '🔥 Мои стрики привычек',
];

/**
 * Полноценный экран чата с AI-тренером внутри приложения.
 */
export const CoachChatScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const [messages, setMessages] = useState<ChatMessage[]>([DEFAULT_GREETING]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const listRef = useRef<FlatList<ChatMessage>>(null);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const s1 = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const s2 = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      s1.remove();
      s2.remove();
    };
  }, []);

  useEffect(() => {
    void (async () => {
      const local = await readJson<ChatMessage[]>('chatHistory', []);
      if (local.length) setMessages(local);
      try {
        const res = await api.getChatHistory();
        if (Array.isArray(res.messages) && res.messages.length) {
          setMessages(res.messages);
          await writeJson('chatHistory', res.messages);
        }
      } catch {
        // Offline fallback
      }
    })();
  }, []);

  const persist = async (next: ChatMessage[]) => {
    await writeJson('chatHistory', next);
    try {
      await api.saveChatHistory(next);
    } catch {
      // Non-fatal
    }
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || sending) return;

    const nowTime = new Date().toLocaleTimeString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit',
    });
    const userMsg: ChatMessage = {
      id: String(Date.now()),
      sender: 'user',
      text,
      timestamp: nowTime,
    };

    const nextWithUser = [...messages, userMsg];
    setMessages(nextWithUser);
    setInput('');
    setSending(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

    try {
      const historyPayload = nextWithUser.slice(-8).map((m) => ({
        role: m.sender === 'user' ? 'user' : 'coach',
        text: m.text,
      }));
      const res = await api.sendChatMessage(text, historyPayload);
      const coachMsg: ChatMessage = {
        id: String(Date.now() + 1),
        sender: 'coach',
        text: res.reply || 'Пустой ответ от тренера.',
        timestamp: new Date().toLocaleTimeString('ru-RU', {
          hour: '2-digit',
          minute: '2-digit',
        }),
      };
      const updated = [...nextWithUser, coachMsg];
      setMessages(updated);
      await persist(updated);
    } catch (e: any) {
      const errMsg: ChatMessage = {
        id: String(Date.now() + 1),
        sender: 'coach',
        text: e?.message || 'Ошибка связи с тренером. Попробуй снова.',
        timestamp: 'Ошибка',
      };
      setMessages([...nextWithUser, errMsg]);
    } finally {
      setSending(false);
    }
  };

  const handleClear = () => {
    Alert.alert('Очистить чат?', 'История сообщений будет сброшена.', [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Очистить',
        style: 'destructive',
        onPress: async () => {
          const reset = [DEFAULT_GREETING];
          setMessages(reset);
          await persist(reset);
        },
      },
    ]);
  };

  return (
    <KeyboardAvoidingView
      style={[
        styles.container,
        { paddingBottom: keyboardVisible ? 10 : Math.max(84, insets.bottom + 66) },
      ]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={insets.top + 58}
    >
      <View style={styles.headerRow}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={styles.dot} />
          <Text style={styles.title}>AI-тренер</Text>
        </View>
        {messages.length > 1 && (
          <Pressable onPress={handleClear} hitSlop={8}>
            <Ionicons name="trash-outline" size={18} color={colors.textMuted} />
          </Pressable>
        )}
      </View>

      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
        renderItem={({ item }) => {
          const isUser = item.sender === 'user';
          return (
            <View style={[styles.bubble, isUser ? styles.bubbleUser : styles.bubbleCoach]}>
              <Text style={[styles.bubbleText, isUser && styles.bubbleTextUser]}>
                {item.text}
              </Text>
              <Text style={[styles.bubbleTime, isUser && { color: colors.accentInk }]}>
                {item.timestamp}
              </Text>
            </View>
          );
        }}
      />

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.promptsBar}
        contentContainerStyle={{ gap: 6, paddingHorizontal: 14 }}
        keyboardShouldPersistTaps="handled"
      >
        {QUICK_PROMPTS.map((q) => (
          <Pressable key={q} style={styles.promptChip} onPress={() => void handleSend(q)}>
            <Text style={styles.promptText}>{q}</Text>
          </Pressable>
        ))}
      </ScrollView>

      <View style={styles.inputRow}>
        <TextInput
          style={styles.input}
          placeholder="Напиши тренеру…"
          placeholderTextColor={colors.textMuted}
          value={input}
          onChangeText={setInput}
          editable={!sending}
          multiline
          maxLength={4000}
        />
        <Pressable
          style={[styles.sendBtn, (!input.trim() || sending) && { opacity: 0.5 }]}
          disabled={!input.trim() || sending}
          onPress={() => void handleSend()}
        >
          {sending ? (
            <ActivityIndicator size="small" color={colors.accentInk} />
          ) : (
            <Ionicons name="send" size={16} color={colors.accentInk} />
          )}
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderColor: colors.borderSoft,
  },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  title: { fontSize: 17, fontWeight: '700', color: colors.text },
  listContent: { padding: 14, gap: 10 },
  bubble: {
    maxWidth: '88%',
    borderRadius: radius.lg,
    padding: 12,
    gap: 4,
  },
  bubbleCoach: {
    alignSelf: 'flex-start',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  bubbleUser: {
    alignSelf: 'flex-end',
    backgroundColor: colors.accent,
  },
  bubbleText: { fontSize: 14, lineHeight: 20, color: colors.text },
  bubbleTextUser: { color: colors.accentInk, fontWeight: '500' },
  bubbleTime: { fontSize: 10, color: colors.textMuted, alignSelf: 'flex-end' },
  promptsBar: { maxHeight: 40, marginBottom: 6 },
  promptChip: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.pill,
    paddingHorizontal: 11,
    paddingVertical: 7,
    justifyContent: 'center',
  },
  promptText: { fontSize: 11, color: colors.textSecondary },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 14,
    paddingTop: 6,
  },
  input: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 10,
    maxHeight: 110,
    color: colors.text,
    fontSize: 15,
  },
  sendBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
