import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeToolResult,
  parseToolArguments,
  readMistralStream,
  utf8Bytes,
  validateToolCalls,
} from '../lib/ai-protocol.js';
import { SseParser } from '../public/src/js/sse.js';

function streamResponse(chunks) {
  const encoded = chunks.map((chunk) => new TextEncoder().encode(chunk));
  let index = 0;
  return {
    body: {
      getReader() {
        return {
          async read() {
            if (index >= encoded.length) return { done: true, value: undefined };
            return { done: false, value: encoded[index++] };
          },
        };
      },
    },
  };
}

test('tool arguments and calls are strictly validated', () => {
  assert.deepEqual(parseToolArguments('{"days":7,"nested":{"ok":true}}'), { days: 7, nested: { ok: true } });
  for (const raw of ['null', '[]', '{bad', '{"__proto__":{"polluted":true}}', JSON.stringify({ value: 'x'.repeat(600) })]) {
    assert.throws(() => parseToolArguments(raw), (err) => err.code === 'invalid_tool_arguments');
  }
  const calls = validateToolCalls([{ id: 'call-1', name: 'get_overview', arguments: '{}' }], ['get_overview']);
  assert.equal(calls[0].id, 'call-1');
  assert.throws(() => validateToolCalls([{ id: '', name: 'get_overview', arguments: '{}' }]), /ids/);
  assert.throws(() => validateToolCalls([
    { id: 'same', name: 'get_overview', arguments: '{}' },
    { id: 'same', name: 'get_overview', arguments: '{}' },
  ]), /unique/);
  assert.throws(() => validateToolCalls([{ id: 'x', name: 'unknown', arguments: '{}' }], ['get_overview']), /Unknown tool/);
  assert.throws(() => validateToolCalls(Array.from({ length: 5 }, (_, index) => ({ id: `x${index}`, name: 'get_overview', arguments: '{}' }))), /At most 4/);
});

test('tool result budgets count UTF-8 bytes and always fit the cap', () => {
  const result = { text: '💪'.repeat(100) };
  const encoded = JSON.stringify(result);
  assert.ok(utf8Bytes(encoded) > encoded.length);
  const fitted = encodeToolResult(result, { name: 'get_overview' }, utf8Bytes(encoded) - 1);
  assert.equal(fitted.truncated, true);
  assert.equal(fitted.fullBytes, utf8Bytes(encoded));
  assert.ok(fitted.bytes <= utf8Bytes(encoded) - 1);
  assert.ok(fitted.bytes <= 256);
  const exact = encodeToolResult(result, { name: 'get_overview' }, utf8Bytes(encoded));
  assert.equal(exact.truncated, false);
  assert.equal(exact.payload, encoded);
  assert.throws(() => encodeToolResult(result, { name: 'get_overview' }, 1), /budget/);
});

test('server SSE parsing handles fragmentation, CRLF, tool deltas, and usage', async () => {
  const chunks = [
    ': comment\r\n\r\n',
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\r\n\r\n',
    'data: {"choices":[{"delta":{"content":"lo"}}]}\r\n\r\n',
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-1', function: { name: 'get_overview', arguments: '{' } }] } }] })}\r\n\r\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'get_overview', arguments: '}' } }] } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\r\n\r\n`,
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\r\n\r\n',
    'data: [DONE]\r\n\r\n',
  ];
  const result = await readMistralStream(streamResponse(chunks));
  assert.equal(result.content, 'Hello');
  assert.equal(result.finishReason, 'tool_calls');
  assert.equal(result.toolCalls.length, 1);
  assert.deepEqual(result.toolCalls[0], { id: 'call-1', name: 'get_overview', arguments: '{}' });
  assert.equal(result.usage.prompt_tokens, 10);
  assert.equal(result.sawDone, true);
});

test('server SSE parsing rejects malformed, incomplete, and inconsistent streams', async () => {
  await assert.rejects(readMistralStream(streamResponse(['data: {bad}\n\n'])), /Malformed JSON/);
  await assert.rejects(readMistralStream(streamResponse(['data: {"choices":[{"delta":{"content":"x"}}]}\n\n'])), /before completion/);
  await assert.rejects(readMistralStream(streamResponse([
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
  ])), /no tool calls/);
  await assert.rejects(readMistralStream(streamResponse([
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"x","function":{"name":"get_overview","arguments":"{}"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
  ])), /invalid finish reason/);
});

test('browser SSE parser handles CRLF, residual events, and completion state', () => {
  const events = [];
  const parser = new SseParser({ onData: (data) => events.push(data) });
  const encoded = new TextEncoder().encode('data: {"delta":"A"}\r\n\r\ndata: {"delta":"B"}\r\n\r\ndata: [DONE]\r\n\r\n');
  parser.push(encoded.slice(0, 17));
  parser.push(encoded.slice(17));
  assert.equal(parser.end(), true);
  assert.deepEqual(events, ['{"delta":"A"}', '{"delta":"B"}']);

  const residualEvents = [];
  const residual = new SseParser({ onData: (data) => residualEvents.push(data) });
  residual.push(new TextEncoder().encode('data: {"delta":"C"}'));
  assert.equal(residual.end(), false);
  assert.deepEqual(residualEvents, ['{"delta":"C"}']);
});
