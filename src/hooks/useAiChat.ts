import { useCallback, useState } from 'react';
import type { AiContext } from '../features/ai/context';
import { answerQuestion, type ChatAnswer } from '../features/ai/chat';
import { askAiService } from '../data/aiProxy';
import type { ChatMessage } from '../components/AiChat';

/**
 * The conversation with the copilot.
 *
 * The deterministic answer of the engine is always computed first and shown
 * immediately. The language model of the server, when there is one, only
 * phrases that answer - it never replaces it and it never adds a number.
 */

function factsFor(context: AiContext): Record<string, unknown> {
  // The candles themselves never leave the device. The facts are enough to
  // phrase an answer, and they are the only thing the model may use.
  return {
    instrument: context.instrument,
    timeframe: context.timeframe,
    price: context.price,
    dataTimestamp: context.dataTimestamp,
    candlesLoaded: context.candlesLoaded,
    atr: context.atr,
    spread: context.spread,
    session: context.session,
    structure: context.structure,
    liquidity: context.liquidity,
    events: context.events,
    gaps: context.gaps,
    mtf: context.mtf,
    setup: context.setup,
    marketState: context.marketState,
    missing: context.missing,
  };
}

export function useAiChat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);

  const ask = useCallback(
    async (context: AiContext | null, question: string) => {
      if (!context) return;
      const answer: ChatAnswer = answerQuestion(context, question);
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      // The deterministic answer is shown straight away.
      setMessages((current) => [
        ...current,
        { id, question, answer },
      ]);
      setBusy(true);

      try {
        const result = await askAiService(question, factsFor(context));
        setMessages((current) =>
          current.map((message) =>
            message.id === id
              ? {
                  ...message,
                  aiText: result.source === 'ai' ? result.text : undefined,
                  aiReason: result.source === 'ai' ? undefined : result.reason,
                }
              : message
          )
        );
      } finally {
        setBusy(false);
      }
    },
    []
  );

  const clear = useCallback(() => setMessages([]), []);

  return { messages, busy, ask, clear };
}
