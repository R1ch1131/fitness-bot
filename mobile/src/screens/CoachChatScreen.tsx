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
  text: 'Привет! 💪 Я твой AI-тренер и нутрициолог. Вижу твои тренировки в Hevy, рацион в YAZIO и книги. Можешь спрашивать что угодно или кидать рецепты, чтобы я забил их блюдом в YAZIO.',
  timestamp: 'Сейчас',
};

const QUICK_PROMPTS = [
  '🍲 Добавить своё блюдо в YAZIO',
  '🍳 Что съесть на ужин (400 ккал)?',
  '🥗 Разбери рацион за сегодня',
  '🏋️ Какая тренировка следующая?',
  '🔥 Мои стрики привычек',
];

function renderInlineMarkdown(line: string, isUser: boolean, keyPrefix: string) {
  // Parse **bold**, *bold*, and `code` inline segments cleanly
  const tokenRe = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`)/g;
  const parts = line.split(tokenRe);
  const baseColor = isUser ? colors.accentInk : colors.text;

  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <Text key={key} style={{ fontWeight: '700', color: baseColor }}>
          {part.slice(2, -2)}
        </Text>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <Text key={key} style={{ fontWeight: '700', color: baseColor }}>
          {part.slice(1, -1)}
        </Text>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <Text
          key={key}
          style={{
            fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
            fontSize: 13,
            backgroundColor: isUser ? 'rgba(0,0,0,0.12)' : 'rgba(121,197,166,0.14)',
            color: isUser ? colors.accentInk : colors.accent,
          }}
        >
          {` ${part.slice(1, -1)} `}
        </Text>
      );
    }
    return (
      <Text key={key} style={{ color: baseColor }}>
        {part}
      </Text>
    );
  });
}

const FormattedMessageText: React.FC<{ text: string; isUser: boolean }> = ({ text, isUser }) => {
  const lines = (text || '').replace(/\r\n/g, '\n').split('\n');

  return (
    <View style={{ gap: 4 }}>
      {lines.map((rawLine, idx) => {
        const trimmed = rawLine.trim();
        if (!trimmed) {
          return <View key={idx} style={{ height: 4 }} />;
        }
        if (/^(?:[-_*]{3,}|━{3,})$/.test(trimmed)) {
          return <View key={idx} style={styles.mdDivider} />;
        }
        const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
        if (headingMatch) {
          return (
            <Text
              key={idx}
              style={[
                styles.mdHeading,
                isUser && { color: colors.accentInk },
              ]}
            >
              {renderInlineMarkdown(headingMatch[2], isUser, `h-${idx}`)}
            </Text>
          );
        }
        const bulletMatch = trimmed.match(/^(?:[-*•])\s+(.+)$/);
        if (bulletMatch) {
          return (
            <Text key={idx} style={[styles.bubbleText, isUser && styles.bubbleTextUser]}>
              {'• '}
              {renderInlineMarkdown(bulletMatch[1], isUser, `b-${idx}`)}
            </Text>
          );
        }
        return (
          <Text key={idx} style={[styles.bubbleText, isUser && styles.bubbleTextUser]}>
            {renderInlineMarkdown(rawLine, isUser, `p-${idx}`)}
          </Text>
        );
      })}
    </View>
  );
};

export const CoachChatScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const [messages, setMessages] = useState<ChatMessage[]>([DEFAULT_GREETING]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);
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
    let active = true;
    void (async () => {
      const local = await readJson<ChatMessage[]>('chatHistory', []);
      const filteredLocal = local.filter((m) => m && m.id !== DEFAULT_GREETING.id);
      if (active && filteredLocal.length) {
        setMessages(filteredLocal);
      }
      try {
        const res = await api.getChatHistory();
        if (!active || !Array.isArray(res.messages)) return;
        const serverMsgs = res.messages.filter((m) => m && m.id !== DEFAULT_GREETING.id);
        if (serverMsgs.length > 0) {
          setMessages(serverMsgs);
          await writeJson('chatHistory', serverMsgs);
        } else {
          setMessages([DEFAULT_GREETING]);
          await writeJson('chatHistory', []);
        }
      } catch {
        // Offline fallback keeps cached history
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const persist = async (next: ChatMessage[]) => {
    const clean = next.filter((m) => m.id !== DEFAULT_GREETING.id);
    await writeJson('chatHistory', clean);
    try {
      await api.saveChatHistory(clean, false);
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

    const baseMessages = messages.filter((m) => m.id !== DEFAULT_GREETING.id);
    const nextWithUser = [...baseMessages, userMsg];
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
    if (clearing) return;
    Alert.alert('Очистить историю чата?', 'Вся переписка и старые отчёты в чате будут удалены с сервера.', [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Очистить',
        style: 'destructive',
        onPress: async () => {
          setClearing(true);
          try {
            await api.saveChatHistory([], true);
            await writeJson('chatHistory', []);
            setMessages([DEFAULT_GREETING]);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          } catch (e: any) {
            Alert.alert('Не удалось очистить', e?.message || 'Проверь связь с сервером или ключ доступа.');
          } finally {
            setClearing(false);
          }
        },
      },
    ]);
  };

  // Keep bottom padding on an INNER view so KeyboardAvoidingView(behavior="padding") never clobbers it to 0
  const navBarClearance = Math.max(10, insets.bottom - 16) + 82;
  const hasRealMessages = messages.some((m) => m.id !== DEFAULT_GREETING.id);

  return (
    <KeyboardAvoidingView
      style={styles.kav}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={insets.top + 56}
    >
      <View style={[styles.inner, { paddingBottom: keyboardVisible ? 10 : navBarClearance }]}>
        <View style={styles.headerRow}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={styles.dot} />
            <Text style={styles.title}>AI-тренер</Text>
          </View>
          {hasRealMessages && (
            <Pressable onPress={handleClear} hitSlop={10} disabled={clearing}>
              {clearing ? (
                <ActivityIndicator size="small" color={colors.textMuted} />
              ) : (
                <Ionicons name="trash-outline" size={18} color={colors.textMuted} />
              )}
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
                <FormattedMessageText text={item.text} isUser={isUser} />
                <Text style={[styles.bubbleTime, isUser && { color: colors.accentInk }]}>
                  {item.timestamp}
                </Text>
              </View>
            );
          }}
        />

        <View style={styles.composerBlock}>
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
              placeholder="Напиши тренеру или скинь рецепт…"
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
        </View>
      </View>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  kav: { flex: 1, backgroundColor: colors.bg },
  inner: { flex: 1 },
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
  listContent: { padding: 14, gap: 10, paddingBottom: 16 },
  bubble: {
    maxWidth: '88%',
    borderRadius: radius.lg,
    padding: 12,
    gap: 6,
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
  mdHeading: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.accent,
    marginTop: 4,
    lineHeight: 20,
  },
  mdDivider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: 4,
    opacity: 0.7,
  },
  composerBlock: {
    borderTopWidth: 1,
    borderColor: colors.borderSoft,
    backgroundColor: colors.bg,
    paddingTop: 8,
  },
  promptsBar: { maxHeight: 38, marginBottom: 8 },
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
