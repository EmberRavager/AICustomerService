/** @jest-environment node */
import ChatService from './chatService';
import { TextEncoder, TextDecoder } from 'util';
Object.assign(global, { TextEncoder, TextDecoder });

jest.mock('axios', () => ({
  __esModule: true,
  default: { create: () => ({
    interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } }
  }) }
}));

function streamResponse(chunks: Uint8Array[]) {
  let index = 0;
  const reader = {
    read: jest.fn(async () =>
      index < chunks.length
        ? { done: false, value: chunks[index++] }
        : { done: true, value: undefined }
    ),
    releaseLock: jest.fn(),
  };
  return { ok: true, body: { getReader: () => reader } };
}

const encode = (text: string) => new TextEncoder().encode(text);
const frame = (payload: unknown) => 'data: ' + JSON.stringify(payload) + '\n\n';
const run = async (chunks: Uint8Array[]) => {
  const response = streamResponse(chunks);
  (global as any).fetch = jest.fn(async () => response);
  (global as any).localStorage = { getItem: () => null };
  const onChunk = jest.fn(), onComplete = jest.fn(), onError = jest.fn();
  await new ChatService().sendMessageStream({ message: 'hello' }, onChunk, onComplete, onError);
  return { onChunk, onComplete, onError };
};

test('buffers split JSON and multi-byte Chinese characters, preserving exact response', async () => {
  const text = '  中文\n\n  行\t  ';
  const bytes = encode(frame({ type: 'content', content: text }) +
    frame({ type: 'done', full_content: text }) + 'data: [DONE]\n\n');
  const { onChunk, onComplete, onError } = await run(
    Array.from(bytes, byte => Uint8Array.of(byte))
  );
  expect(onChunk).toHaveBeenCalledTimes(1);
  expect(onChunk).toHaveBeenCalledWith(text);
  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(onComplete).toHaveBeenCalledWith(text);
  expect(onError).not.toHaveBeenCalled();
});

test('uses canonical full_content when it differs from incremental content', async () => {
  const { onComplete, onError } = await run([encode(
    frame({ type: 'content', content: 'partial' }) +
    frame({ type: 'done', full_content: 'actual exact\nanswer' }))]);
  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(onComplete).toHaveBeenCalledWith('actual exact\nanswer');
  expect(onError).not.toHaveBeenCalled();
});

test('finishes once on a legacy DONE sentinel when text has arrived', async () => {
  const { onComplete, onError } = await run([encode(
    frame({ type: 'content', content: 'hello' }) + 'data: [DONE]\n\n')]);
  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(onComplete).toHaveBeenCalledWith('hello');
  expect(onError).not.toHaveBeenCalled();
});

test('reports one error on EOF without a terminal frame', async () => {
  const { onComplete, onError } = await run([encode(frame({ type: 'content', content: 'partial' }))]);
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onComplete).not.toHaveBeenCalled();
});

test('preserves server error and ignores later DONE sentinel', async () => {
  const { onComplete, onError } = await run([encode(
    frame({ type: 'error', error: 'failed' }) + 'data: [DONE]\n\n')]);
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledWith('failed');
  expect(onComplete).not.toHaveBeenCalled();
});

test('rejects a malformed content frame instead of silently losing it', async () => {
  const { onComplete, onError } = await run([encode('data: {"type":"content"\n\n')]);
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onComplete).not.toHaveBeenCalled();
});

test('defaults to same-origin SSE but honors an explicit backend URL', async () => {
  const original = process.env.REACT_APP_API_URL;
  try {
    delete process.env.REACT_APP_API_URL;
    await run([encode(frame({ type: 'done', full_content: 'ok' }))]);
    expect(global.fetch).toHaveBeenCalledWith('/api/chat/stream', expect.anything());
    process.env.REACT_APP_API_URL = 'https://customer.example/';
    await run([encode(frame({ type: 'done', full_content: 'ok' }))]);
    expect(global.fetch).toHaveBeenCalledWith('https://customer.example/api/chat/stream', expect.anything());
  } finally {
    if (original === undefined) delete process.env.REACT_APP_API_URL;
    else process.env.REACT_APP_API_URL = original;
  }
});
