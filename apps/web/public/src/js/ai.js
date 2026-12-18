import { $, api, escapeHtml, fmtDateTime, requestHeaders, showToast } from './core.js';
import { renderMarkdown } from './markdown.js';

let chatHistory = [];
let serverKeyAvailable = false;

export function setServerKeyAvailable(value) {
  serverKeyAvailable = !!value;
}

function setAiStatus(message) {
  $('ai-status').textContent = message;
}

function appendChatMsg(role, content) {
  const log = $('chat-log');
  const bubble = document.createElement('div');
  bubble.className = `msg ${role}`;
  bubble.innerHTML = `<div class="msg-role">${role === 'user' ? 'You' : 'Coach'}</div><div class="msg-body"></div>`;
  const body = bubble.querySelector('.msg-body');
  body.innerHTML = content ? renderMarkdown(content) : '<span class="thinking">Thinking…</span>';
  log.appendChild(bubble);
  log.scrollTop = log.scrollHeight;
  return bubble;
}

function summarizeArgs(args) {
  const entries = Object.entries(args ?? {});
  if (!entries.length) return '';
  return entries.map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`).join(', ');
}

function renderSources(bubble, calls, meta) {
  if (!calls.length && !meta) return;
  const footer = document.createElement('div');
  footer.className = 'msg-sources';
  footer.innerHTML = `<details><summary>Sources${calls.length ? ` · ${calls.length} tool call${calls.length === 1 ? '' : 's'}` : ''}</summary>
    <ul>${
      calls
        .map(
          (call) =>
            `<li><code>${escapeHtml(call.name)}</code>${summarizeArgs(call.arguments) ? ` · ${escapeHtml(summarizeArgs(call.arguments))}` : ''} · ${call.bytes} B${call.truncated ? ' <span class="warn">truncated</span>' : ''}</li>`,
        )
        .join('') || '<li class="fineprint">No tools were called.</li>'
    }</ul>
    ${
      meta
        ? `<p class="fineprint">${meta.rounds} round${meta.rounds === 1 ? '' : 's'} · ~${meta.promptTokensEst} prompt tokens · ${meta.toolResultBytes} B tool results · data synced ${meta.dataSyncedAt ? fmtDateTime(meta.dataSyncedAt) : 'never'}${meta.budget ? ` · ${meta.budget.used}/${meta.budget.limit} requests this hour` : ''}</p>`
        : ''
    }
  </details>`;
  bubble.appendChild(footer);
}

async function renderChatHistory() {
  const log = $('chat-log');
  if (!log) return;
  try {
    const data = await api('/api/chat');
    if (!data.messages?.length) {
      chatHistory = [];
      log.innerHTML = '';
      return;
    }
    chatHistory = data.messages.map((message) => ({ role: message.role, content: message.content }));
    log.innerHTML = '';
    for (const message of data.messages) appendChatMsg(message.role, message.content);
    setAiStatus(`Restored ${data.messages.length} messages${data.updatedAt ? ` · saved ${fmtDateTime(data.updatedAt)}` : ''}`);
  } catch {
    chatHistory = [];
  }
}

export async function loadAiPreview() {
  await renderChatHistory();
  try {
    const preview = await api('/api/analyze/preview');
    $('ai-inspector-body').innerHTML = `
      <p class="fineprint">${escapeHtml(preview.privacy.sendsToMistral)}.</p>
      <p class="fineprint">Contract: ${preview.toolCount} tools · ~${preview.contractTokensEst} tokens · max ${preview.limits.maxRounds} rounds · ${preview.limits.toolResultBudgetBytes} B tool budget · ${preview.limits.perToolResultMaxBytes} B per result · ${preview.limits.requestsPerHour} requests/hour.</p>
      <p class="fineprint">Cache: ${preview.data.workouts} workouts, ${preview.data.templates} templates, ${preview.data.routines} routines, ${preview.data.measurements} measurements · synced ${preview.data.syncedAt ? fmtDateTime(preview.data.syncedAt) : 'never'}${preview.data.stale ? ' <span class="warn">(stale)</span>' : ''}.</p>
      <details><summary>Tool list (${preview.toolCount})</summary><ul>${preview.tools
        .map((tool) => `<li><code>${escapeHtml(tool.name)}</code> — ${escapeHtml(String(tool.description).split('.')[0])}</li>`)
        .join('')}</ul></details>
      <p class="fineprint">Key storage: ${escapeHtml(preview.privacy.keyStorage)}. Chat persistence: ${escapeHtml(preview.privacy.chatPersistence)}.</p>`;
  } catch (err) {
    $('ai-inspector-body').innerHTML = `<p class="fineprint">${escapeHtml(err.message)}</p>`;
  }
}

export async function testKey() {
  const key = $('mistral-key').value.trim();
  const status = $('key-status');
  const button = $('test-key-btn');
  if (!key && !serverKeyAvailable) {
    status.className = 'fineprint key-bad';
    status.textContent = 'Paste your Mistral API key first.';
    return;
  }
  button.disabled = true;
  status.className = 'fineprint';
  status.textContent = 'Checking key against the Mistral API…';
  try {
    await storeKeyIfRequested(key);
    const headers = requestHeaders();
    if (key) headers.Authorization = `Bearer ${key}`;
    const res = await fetch('/api/analyze/verify', { method: 'POST', headers });
    const data = await res.json().catch(() => ({}));
    if (data.ok) {
      const sample = (data.sample ?? []).slice(0, 3).join(', ');
      status.className = 'fineprint key-ok';
      status.textContent = `Key works — ${data.models} models available${sample ? ` (${sample}…)` : ''}.`;
    } else {
      status.className = 'fineprint key-bad';
      status.textContent = `Key rejected: ${data.message || `HTTP ${data.status}`}${data.hint ? ` — ${data.hint}` : ''}`;
    }
  } catch (err) {
    status.className = 'fineprint key-bad';
    status.textContent = `Key check failed: ${err.message}`;
  } finally {
    button.disabled = false;
  }
}

async function storeKeyIfRequested(key) {
  const inSession = $('key-in-session').checked;
  if (inSession) {
    if (!key && serverKeyAvailable) return;
    const res = await fetch('/api/key', {
      method: 'POST',
      headers: requestHeaders(),
      body: JSON.stringify({ key }),
    });
    if (!res.ok) throw new Error('Could not save the key in the server session');
    serverKeyAvailable = true;
    localStorage.removeItem('hh_mistral_key');
    return;
  }
  if (!key) throw new Error('Enter your Mistral API key first');
  const res = await fetch('/api/key', { method: 'DELETE', headers: requestHeaders() });
  if (!res.ok) throw new Error('Could not remove the key from the server session');
  serverKeyAvailable = false;
  localStorage.setItem('hh_mistral_key', key);
}

export async function newChat() {
  try {
    const res = await fetch('/api/chat', { method: 'DELETE', headers: requestHeaders() });
    if (!res.ok) throw new Error('Could not clear the saved conversation');
    chatHistory = [];
    $('chat-log').innerHTML = '';
    setAiStatus('');
    $('ai-prompt').focus();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

export async function sendChat() {
  const key = $('mistral-key').value.trim();
  const model = $('mistral-model').value.trim();
  const prompt = $('ai-prompt').value.trim();
  if (!key && !serverKeyAvailable) return setAiStatus('Enter your Mistral API key first (API key section above).');
  if (!prompt) return setAiStatus('Type a message first.');
  localStorage.setItem('hh_mistral_model', model);
  try {
    await storeKeyIfRequested(key);
  } catch (err) {
    return setAiStatus(err.message);
  }
  const button = $('analyze-btn');
  const input = $('ai-prompt');
  button.disabled = true;
  input.disabled = true;
  setAiStatus(`Streaming · ${model}…`);
  appendChatMsg('user', prompt);
  input.value = '';
  chatHistory.push({ role: 'user', content: prompt });
  const bubble = appendChatMsg('assistant', '');
  const bubbleBody = bubble.querySelector('.msg-body');
  const calls = [];
  let meta = null;
  let full = '';
  let paintQueued = false;
  const schedulePaint = () => {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => {
      paintQueued = false;
      bubbleBody.innerHTML = renderMarkdown(full);
      $('chat-log').scrollTop = $('chat-log').scrollHeight;
    });
  };
  try {
    const headers = requestHeaders();
    if (key) headers.Authorization = `Bearer ${key}`;
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers,
      body: JSON.stringify({ messages: chatHistory, model }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        for (const line of raw.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let chunk;
          try {
            chunk = JSON.parse(data);
          } catch {
            continue;
          }
          if (chunk.error) throw new Error(chunk.error);
          if (chunk.reset) {
            full = '';
            bubbleBody.innerHTML = '<span class="thinking">Checking your data…</span>';
            continue;
          }
          if (chunk.tool) {
            calls.push(chunk.tool);
            setAiStatus(`Reading ${chunk.tool.name.replace(/_/g, ' ')}…`);
            continue;
          }
          if (chunk.meta) {
            meta = chunk.meta;
            continue;
          }
          if (typeof chunk.delta === 'string' && chunk.delta) {
            full += chunk.delta;
            schedulePaint();
          }
        }
      }
    }
    bubbleBody.innerHTML = renderMarkdown(full) || '<em>Empty response.</em>';
    chatHistory.push({ role: 'assistant', content: full });
    renderSources(bubble, calls, meta);
    const used = calls.length ? ` · ${calls.length} tool call${calls.length === 1 ? '' : 's'}` : ' · no tool calls';
    const budget = meta?.budget ? ` · ${meta.budget.used}/${meta.budget.limit} this hour` : '';
    setAiStatus(`Done · ${model}${used}${budget}`);
  } catch (err) {
    bubbleBody.textContent = `Error: ${err.message}`;
    bubble.classList.add('error');
    setAiStatus('Failed');
    showToast(`Analysis failed: ${err.message}`, 'error');
  } finally {
    button.disabled = false;
    input.disabled = false;
    input.focus();
  }
}
