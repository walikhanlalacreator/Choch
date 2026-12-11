/**
 * The wire format of the live stream.
 *
 * The server sends server sent events: a name, a JSON payload and a blank
 * line. The parser here is pure and incremental, so it can be fed one chunk
 * at a time and never loses a frame that was split across two chunks.
 *
 * The module holds no React Native code, so the test runner can use it.
 */

export type StreamEventName = 'snapshot' | 'bar' | 'quote' | 'status' | 'warning';

export interface StreamEnvelope {
  event: StreamEventName;
  data: unknown;
}

/**
 * The state of the connection between the app and the server.
 *
 * `connecting`   - the first connection attempt is running
 * `live`         - the stream is open and events arrive
 * `reconnecting` - the stream was lost and a retry is scheduled
 * `disconnected` - the stream is not available
 */
export type StreamConnection = 'connecting' | 'live' | 'reconnecting' | 'disconnected';

/**
 * Splits a chunk of the stream into its events.
 *
 * The returned events are complete. A frame that is still incomplete stays in
 * the buffer of the caller and is completed by the next chunk.
 */
export function createSseParser(): {
  push: (chunk: string) => StreamEnvelope[];
  flush: () => StreamEnvelope[];
} {
  let buffer = '';

  const parseBlocks = (blocks: string[]): StreamEnvelope[] => {
    const events: StreamEnvelope[] = [];
    for (const block of blocks) {
      const lines = block.split('\n');
      let name: StreamEventName | null = null;
      const dataLines: string[] = [];
      for (const line of lines) {
        if (!line || line.startsWith(':')) continue;
        const separator = line.indexOf(':');
        const field = separator === -1 ? line : line.slice(0, separator);
        let value = separator === -1 ? '' : line.slice(separator + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') {
          name = value as StreamEventName;
        } else if (field === 'data') {
          dataLines.push(value);
        }
      }
      if (!name || !dataLines.length) continue;
      const raw = dataLines.join('\n');
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        // A payload that was written over several lines is still one frame.
        // The lines are joined without the breaks and parsed again.
        try {
          data = JSON.parse(dataLines.join(''));
        } catch {
          // A frame that is not valid JSON is dropped rather than guessed at.
          continue;
        }
      }
      events.push({ event: name, data });
    }
    return events;
  };

  return {
    push(chunk: string): StreamEnvelope[] {
      buffer += chunk;
      const parts = buffer.split('\n\n');
      // The last part is either empty or an incomplete frame.
      buffer = parts.pop() ?? '';
      return parseBlocks(parts);
    },
    flush(): StreamEnvelope[] {
      if (!buffer.trim()) {
        buffer = '';
        return [];
      }
      const rest = buffer;
      buffer = '';
      return parseBlocks([rest]);
    },
  };
}

/**
 * Decodes bytes into text without relying on a platform specific decoder.
 *
 * Hermes does not always provide `TextDecoder`, so the bytes are decoded
 * here. A multi byte character that is split across two chunks is held back
 * until the rest of it arrives.
 */
export function createUtf8Decoder(): {
  decode: (chunk: Uint8Array) => string;
  flush: () => string;
} {
  let pending: number[] = [];

  return {
    decode(chunk: Uint8Array): string {
      const bytes = pending.concat(Array.from(chunk));
      pending = [];
      let text = '';
      let index = 0;
      while (index < bytes.length) {
        const byte = bytes[index];
        let codePoint = -1;
        let size = 0;
        if (byte < 0x80) {
          codePoint = byte;
          size = 1;
        } else if ((byte & 0xe0) === 0xc0) {
          codePoint = byte & 0x1f;
          size = 2;
        } else if ((byte & 0xf0) === 0xe0) {
          codePoint = byte & 0x0f;
          size = 3;
        } else if ((byte & 0xf8) === 0xf0) {
          codePoint = byte & 0x07;
          size = 4;
        } else {
          // A byte that cannot start a sequence is dropped.
          index += 1;
          continue;
        }
        if (index + size > bytes.length) {
          // The character is incomplete; wait for the next chunk.
          pending = bytes.slice(index);
          break;
        }
        let valid = true;
        for (let offset = 1; offset < size; offset += 1) {
          const continuation = bytes[index + offset];
          if ((continuation & 0xc0) !== 0x80) {
            valid = false;
            break;
          }
          codePoint = (codePoint << 6) | (continuation & 0x3f);
        }
        index += size;
        if (!valid) continue;
        if (codePoint > 0xffff) {
          const adjusted = codePoint - 0x10000;
          text += String.fromCharCode(0xd800 + (adjusted >> 10), 0xdc00 + (adjusted & 0x3ff));
        } else {
          text += String.fromCharCode(codePoint);
        }
      }
      return text;
    },
    flush(): string {
      if (!pending.length) return '';
      const text = String.fromCharCode(...pending);
      pending = [];
      return text;
    },
  };
}
