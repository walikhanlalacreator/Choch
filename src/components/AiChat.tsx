import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { COLORS } from '../constants';
import type { AiContext } from '../features/ai/context';
import {
  answerQuestion,
  SUGGESTED_QUESTIONS,
  type ChatAnswer,
} from '../features/ai/chat';
import { askAiService } from '../data/aiProxy';
import { Card, CardTitle, Pill, SectionLabel } from './ui';

/**
 * The chat of the copilot.
 *
 * The answer is always computed from the facts of the chart. When the server
 * has a language model configured, its phrasing is shown underneath the
 * deterministic answer - never instead of it.
 */

export interface ChatMessage {
  id: string;
  question: string;
  answer: ChatAnswer;
  /** the phrasing of the language model, when the server provided one */
  aiText?: string;
  /** why the language model was not used */
  aiReason?: string;
}

export function AiChat({
  context,
  messages,
  onAsk,
  busy,
}: {
  context: AiContext | null;
  messages: ChatMessage[];
  onAsk: (question: string) => void;
  busy: boolean;
}) {
  const [input, setInput] = useState('');

  const submit = useCallback(() => {
    const text = input.trim();
    if (!text) return;
    setInput('');
    onAsk(text);
  }, [input, onAsk]);

  const suggestions = useMemo(() => SUGGESTED_QUESTIONS, []);

  return (
    <Card>
      <CardTitle>Ask AI</CardTitle>

      {!context ? (
        <Text style={styles.muted}>Waiting for the market data.</Text>
      ) : (
        <>
          <Text style={styles.hint}>
            The copilot answers from the candles that are on screen. It never invents a price and it
            never creates a signal.
          </Text>

          <View style={styles.suggestions}>
            {suggestions.map((suggestion) => (
              <Pressable
                key={suggestion.id}
                onPress={() => onAsk(suggestion.text)}
                style={styles.suggestion}
                accessibilityRole="button"
                accessibilityLabel={suggestion.text}
              >
                <Text style={styles.suggestionText}>{suggestion.text}</Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.inputRow}>
            <TextInput
              value={input}
              onChangeText={setInput}
              onSubmitEditing={submit}
              placeholder="Ask about this chart…"
              placeholderTextColor={COLORS.faint}
              style={styles.input}
              returnKeyType="send"
              accessibilityLabel="Ask the copilot a question"
            />
            <Pressable
              onPress={submit}
              style={[styles.send, busy ? styles.sendBusy : null]}
              accessibilityRole="button"
              accessibilityLabel="Send the question"
            >
              <Text style={styles.sendText}>{busy ? '…' : 'Ask'}</Text>
            </Pressable>
          </View>

          {messages.length ? (
            <View style={styles.messages}>
              {messages.map((message) => (
                <View key={message.id} style={styles.message}>
                  <Text style={styles.question}>{message.question}</Text>
                  {message.answer.lines.map((line, index) => (
                    <Text key={`${message.id}-${index}`} style={styles.answerLine}>
                      {line}
                    </Text>
                  ))}
                  {message.aiText ? (
                    <View style={styles.aiBox}>
                      <Pill text="phrased by the model" color={COLORS.accent} />
                      <Text style={styles.aiText}>{message.aiText}</Text>
                      <Text style={styles.aiNote}>
                        The wording comes from a language model on the server. The facts above come
                        from the candles, and only the facts above are used for the reading.
                      </Text>
                    </View>
                  ) : message.aiReason ? (
                    <Text style={styles.aiReason}>
                      The server did not phrase this answer ({message.aiReason}). The deterministic
                      reading above is the answer.
                    </Text>
                  ) : null}
                  <Text style={styles.note}>{message.answer.note}</Text>
                </View>
              ))}
            </View>
          ) : (
            <SectionLabel>No question asked yet</SectionLabel>
          )}
        </>
      )}
    </Card>
  );
}

/**
 * Builds the deterministic answer of a question.
 *
 * It is exported so the screen can show the answer immediately, while the
 * server is still thinking.
 */
export function localAnswer(context: AiContext, question: string): ChatAnswer {
  return answerQuestion(context, question);
}

export { answerQuestion };
export const ChatScrollView = ScrollView;

const styles = StyleSheet.create({
  hint: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
  },
  muted: {
    color: COLORS.muted,
    fontSize: 12,
  },
  suggestions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  suggestion: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.panelAlt,
  },
  suggestionText: {
    color: COLORS.muted,
    fontSize: 11,
  },
  inputRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  input: {
    flex: 1,
    color: COLORS.text,
    fontSize: 12.5,
    backgroundColor: COLORS.panelAlt,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  send: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
  },
  sendBusy: {
    opacity: 0.6,
  },
  sendText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  messages: {
    gap: 10,
  },
  message: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    padding: 10,
    backgroundColor: COLORS.panelAlt,
    gap: 4,
  },
  question: {
    color: COLORS.text,
    fontSize: 12.5,
    fontWeight: '700',
  },
  answerLine: {
    color: COLORS.muted,
    fontSize: 11.5,
    lineHeight: 16,
  },
  aiBox: {
    marginTop: 6,
    gap: 4,
  },
  aiText: {
    color: COLORS.text,
    fontSize: 11.5,
    lineHeight: 16,
  },
  aiNote: {
    color: COLORS.faint,
    fontSize: 10,
    lineHeight: 14,
  },
  aiReason: {
    color: COLORS.faint,
    fontSize: 10.5,
    lineHeight: 15,
    marginTop: 4,
  },
  note: {
    color: COLORS.faint,
    fontSize: 10,
    lineHeight: 14,
    fontStyle: 'italic',
  },
});
