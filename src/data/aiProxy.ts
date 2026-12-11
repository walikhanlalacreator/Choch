import { resolveServerBaseUrl } from './serverUrl';

/**
 * The client side of the AI bridge.
 *
 * The route lives on the server, so the key of the model is never part of the
 * bundle. When the server has no model configured - or the call fails - the
 * answer comes from the deterministic engine of the application instead.
 */

export interface AiFactPayload {
  [key: string]: unknown;
}

export interface AiProxyResult {
  source: 'ai' | 'local';
  text?: string;
  model?: string;
  reason?: string;
}

const ENDPOINT = '/api/ai-explain';

/**
 * Asks the server to phrase an answer from the facts.
 *
 * The function never throws: a failure is reported as a local answer, so the
 * user always gets the deterministic reading.
 */
export async function askAiService(
  question: string,
  facts: AiFactPayload,
  timeoutMs = 30000
): Promise<AiProxyResult> {
  const base = resolveServerBaseUrl();
  const url = `${base}${ENDPOINT}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ question, facts }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return { source: 'local', reason: `the server answered HTTP ${response.status}` };
    }

    const payload = (await response.json()) as {
      source?: 'ai' | 'local';
      text?: string;
      model?: string;
      reason?: string;
    };

    if (payload.source === 'ai' && typeof payload.text === 'string' && payload.text.trim()) {
      return { source: 'ai', text: payload.text.trim(), model: payload.model };
    }
    return { source: 'local', reason: payload.reason ?? 'no model is configured on the server' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { source: 'local', reason: `the AI service is not reachable (${message})` };
  } finally {
    clearTimeout(timer);
  }
}
