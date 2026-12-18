export const MAX_PARALLEL_TOOL_CALLS = 4;
export const MIN_TOOL_RESULT_BYTES = 256;

const MAX_ARGUMENT_CHARS = 4096;
const MAX_SSE_BUFFER_CHARS = 1_000_000;

export class AiProtocolError extends Error {
  constructor(message, code = 'invalid_ai_protocol', statusCode = 502) {
    super(message);
    this.name = 'AiProtocolError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function cleanArgument(value, depth, state) {
  state.nodes += 1;
  if (state.nodes > 50 || depth > 4) throw new AiProtocolError('Tool arguments are too deeply nested or large', 'invalid_tool_arguments');
  if (value == null || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (value.length > 512) throw new AiProtocolError('Tool argument strings are too long', 'invalid_tool_arguments');
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new AiProtocolError('Tool argument numbers must be finite', 'invalid_tool_arguments');
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 20) throw new AiProtocolError('Tool argument arrays are too large', 'invalid_tool_arguments');
    return value.map((entry) => cleanArgument(entry, depth + 1, state));
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length > 20) throw new AiProtocolError('Tool argument objects are too large', 'invalid_tool_arguments');
    const output = {};
    for (const [key, entry] of entries) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) {
        throw new AiProtocolError('Tool arguments contain a forbidden key', 'invalid_tool_arguments');
      }
      output[key] = cleanArgument(entry, depth + 1, state);
    }
    return output;
  }
  throw new AiProtocolError('Unsupported tool argument value', 'invalid_tool_arguments');
}

export function parseToolArguments(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return {};
  if (text.length > MAX_ARGUMENT_CHARS) throw new AiProtocolError('Tool arguments are too large', 'invalid_tool_arguments');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AiProtocolError('Tool arguments must be valid JSON', 'invalid_tool_arguments');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AiProtocolError('Tool arguments must be a JSON object', 'invalid_tool_arguments');
  }
  return cleanArgument(parsed, 0, { nodes: 0 });
}

/**
 * @param {Array<{ id?: string, name?: string, arguments?: string }>} calls
 * @param {string[] | null} [allowedNames]
 */
export function validateToolCalls(calls, allowedNames = null) {
  if (!Array.isArray(calls) || calls.length > MAX_PARALLEL_TOOL_CALLS) {
    throw new AiProtocolError(`At most ${MAX_PARALLEL_TOOL_CALLS} parallel tool calls are allowed`, 'too_many_tool_calls');
  }
  const ids = new Set();
  return calls.map((call) => {
    const id = String(call?.id ?? '').trim();
    const name = String(call?.name ?? '').trim();
    if (!id || id.length > 128 || ids.has(id)) throw new AiProtocolError('Tool call ids must be present and unique', 'invalid_tool_call');
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(name)) throw new AiProtocolError('Tool call name is invalid', 'invalid_tool_call');
    if (allowedNames && !allowedNames.includes(name)) throw new AiProtocolError(`Unknown tool: ${name}`, 'unknown_tool');
    ids.add(id);
    const rawArguments = String(call?.arguments ?? '').trim() || '{}';
    return { id, name, arguments: rawArguments, args: parseToolArguments(rawArguments) };
  });
}

export function utf8Bytes(value) {
  return Buffer.byteLength(String(value), 'utf8');
}

export function encodeToolResult(result, call, cap) {
  const limit = Math.max(0, Math.floor(Number(cap) || 0));
  let encoded;
  try {
    encoded = JSON.stringify(result) ?? 'null';
  } catch {
    throw new AiProtocolError('Tool result could not be encoded', 'tool_result_encoding');
  }
  const fullBytes = utf8Bytes(encoded);
  if (fullBytes <= limit) return { payload: encoded, bytes: fullBytes, fullBytes, truncated: false };
  /** @type {{ error: string, tool: string, bytes: number, hint?: string }} */
  let error = { error: 'result_too_large', tool: call.name, bytes: fullBytes, hint: 'Narrow the request.' };
  let payload = JSON.stringify(error);
  if (utf8Bytes(payload) > limit) {
    error = { error: 'result_too_large', tool: call.name, bytes: fullBytes };
    payload = JSON.stringify(error);
  }
  if (utf8Bytes(payload) > limit) payload = JSON.stringify({ error: 'result_too_large' });
  const bytes = utf8Bytes(payload);
  if (bytes > limit) throw new AiProtocolError('Tool result budget is too small', 'tool_budget');
  return { payload, bytes, fullBytes, truncated: true };
}

export async function readMistralStream(resMistral, handlers = {}) {
  if (!resMistral?.body) throw new AiProtocolError('Mistral returned no SSE body', 'invalid_sse');
  const reader = resMistral.body.getReader();
  const decoder = new TextDecoder();
  const toolCalls = new Map();
  let buffer = '';
  let content = '';
  let finishReason = null;
  let usage = null;
  let sawDone = false;

  const processEvent = (raw) => {
    const data = raw
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
      .trim();
    if (!data) return;
    if (data === '[DONE]') {
      sawDone = true;
      return;
    }
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      throw new AiProtocolError('Malformed JSON in Mistral SSE event', 'invalid_sse');
    }
    if (chunk.usage && typeof chunk.usage === 'object') usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta ?? {};
    for (const call of delta.tool_calls ?? []) {
      const index = call.index ?? 0;
      if (!Number.isInteger(index) || index < 0 || index > 63) throw new AiProtocolError('Invalid tool call index', 'invalid_tool_call');
      const current = toolCalls.get(index) ?? { id: '', name: '', arguments: '' };
      if (call.id) {
        if (current.id && current.id !== call.id) throw new AiProtocolError('Tool call id changed during streaming', 'invalid_tool_call');
        current.id = call.id;
      }
      if (call.function?.name) current.name = call.function.name;
      if (call.function?.arguments) current.arguments += call.function.arguments;
      toolCalls.set(index, current);
      handlers.onToolCall?.(current);
    }
    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content;
      handlers.onText?.(delta.content);
    }
  };

  const drain = (final = false) => {
    while (true) {
      const match = buffer.match(/\r?\n\r?\n/);
      if (!match) break;
      const index = match.index ?? 0;
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + match[0].length);
      processEvent(raw);
    }
    if (final && buffer.trim()) {
      const raw = buffer;
      buffer = '';
      processEvent(raw);
    }
    if (buffer.length > MAX_SSE_BUFFER_CHARS) throw new AiProtocolError('Mistral SSE buffer exceeded its limit', 'sse_too_large');
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    drain();
  }
  buffer += decoder.decode();
  drain(true);

  const calls = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call);
  if (calls.length > MAX_PARALLEL_TOOL_CALLS) throw new AiProtocolError('Too many parallel tool calls', 'too_many_tool_calls');
  if (finishReason === 'tool_calls' && calls.length === 0) throw new AiProtocolError('Tool finish reason had no tool calls', 'invalid_tool_sequence');
  if (calls.length && finishReason && finishReason !== 'tool_calls') throw new AiProtocolError('Tool calls had an invalid finish reason', 'invalid_tool_sequence');
  if (!sawDone && !finishReason) throw new AiProtocolError('Mistral SSE stream ended before completion', 'incomplete_sse');
  return { content, finishReason, toolCalls: calls, usage, sawDone };
}
