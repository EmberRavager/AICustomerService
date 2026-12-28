/**
 * Consume complete SSE events independently of transport chunk boundaries.
 * Backend adapters currently deliver a completed response through SSE; this
 * also supports future incremental content events and legacy [DONE] markers.
 */
export async function consumeChatStream(
  reader: Pick<ReadableStreamDefaultReader<Uint8Array>, 'read'>,
  onChunk: (chunk: string) => void
): Promise<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let dataLines: string[] = [];
  let accumulated = '';
  let receivedContent = false;

  function dispatch(): string | undefined {
    if (!dataLines.length) return undefined;
    const payload = dataLines.join('\n');
    dataLines = [];

    if (payload.trim() === '[DONE]') {
      if (!receivedContent) throw new Error('响应流未包含完成内容，请重试。');
      return accumulated;
    }

    let event: { type?: string; content?: unknown; full_content?: unknown; error?: unknown };
    try {
      event = JSON.parse(payload);
      if (!event || typeof event !== 'object') throw new Error('invalid event');
    } catch {
      throw new Error('响应流格式错误，请重试。');
    }

    if (event.type === 'content') {
      if (typeof event.content !== 'string') throw new Error('响应流内容格式错误，请重试。');
      receivedContent = true;
      accumulated += event.content;
      onChunk(event.content);
    } else if (event.type === 'done') {
      // The server's persisted response is authoritative, not a possibly
      // incomplete reconstruction of incremental chunks.
      if (typeof event.full_content === 'string') return event.full_content;
      if (receivedContent) return accumulated;
      throw new Error('响应流未包含完成内容，请重试。');
    } else if (event.type === 'error' || event.type === 'validation_error' || event.type === 'server_error') {
      throw new Error(typeof event.error === 'string' ? event.error : '服务器内部错误，请稍后重试');
    }
    return undefined;
  }

  function feed(text: string): string | undefined {
    buffer += text;
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).replace(/\r$/, '');
      buffer = buffer.slice(end + 1);
      if (line === '') {
        const result = dispatch();
        if (result !== undefined) return result;
      } else if (line === 'data') {
        dataLines.push('');
      } else if (line.startsWith('data:')) {
        // SSE allows a single optional space after the colon. Never trim
        // payload text or alter the model's whitespace.
        dataLines.push(line.slice(5).replace(/^ /, ''));
      }
      // Comments, id/event/retry fields are not part of this API payload.
    }
    return undefined;
  }

  while (true) {
    const { done, value } = await reader.read();
    const result = feed(done ? decoder.decode() : decoder.decode(value, { stream: true }));
    if (result !== undefined) return result;
    if (done) {
      // A terminal frame is required; otherwise the UI must not look like
      // it is still generating or report incomplete text as success.
      throw new Error('响应流意外结束，请重试。');
    }
  }
}
