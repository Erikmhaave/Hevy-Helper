const $ = (id) => document.getElementById(id);

let state = { page: 1, query: '', overview: null };

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (res.status === 401) {
    showLogin();
    throw new Error('Not logged in');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function showLogin() {
  $('app').classList.add('hidden');
  $('login-view').classList.remove('hidden');
}

function fmtInt(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function renderStats(o) {
  const stats = [
    { label: 'Workouts', value: fmtInt(o.totalWorkouts), sub: o.trainingSince ? `since ${fmtDate(o.trainingSince)}` : '' },
    { label: 'Total volume', value: `${fmtInt(o.totalVolumeKg)} kg`, sub: `${fmtInt(o.totalSets)} sets` },
    { label: 'This month', value: o.workoutsThisMonth, sub: `${fmtInt(o.volumeThisMonthKg)} kg volume` },
    { label: 'Streak', value: `${o.currentStreakDays} days`, sub: `last: ${fmtDate(o.lastWorkout)}` },
  ];
  $('stat-grid').innerHTML = stats
    .map((s) => `<div class="stat"><div class="label">${s.label}</div><div class="value">${s.value}</div><div class="sub">${s.sub}</div></div>`)
    .join('');
}

function renderVolumeChart(monthly) {
  const el = $('volume-chart');
  const data = (monthly || []).slice(-12);
  if (!data.length) {
    el.innerHTML = '<p class="fineprint">No data yet.</p>';
    return;
  }
  const W = 520, H = 180, PAD = 28;
  const max = Math.max(...data.map((d) => d.volumeKg), 1);
  const bw = (W - PAD * 2) / data.length;
  const bars = data
    .map((d, i) => {
      const h = Math.max(2, (d.volumeKg / max) * (H - PAD * 2));
      const x = PAD + i * bw + bw * 0.15;
      const y = H - PAD - h;
      const w = bw * 0.7;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="#6e8bff"><title>${escapeHtml(d.month)}: ${fmtInt(d.volumeKg)} kg, ${d.workouts} workouts</title></rect>
        <text x="${(x + w / 2).toFixed(1)}" y="${H - 10}" font-size="10" fill="#9aa4b2" text-anchor="middle">${escapeHtml(d.month.slice(5))}</text>`;
    })
    .join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}">${bars}</svg>`;
}

function renderTopExercises(list) {
  const el = $('top-exercises');
  if (!list?.length) {
    el.innerHTML = '<p class="fineprint">No data yet.</p>';
    return;
  }
  el.innerHTML = list
    .map(
      (e) => `<div class="exercise-row">
        <div><div class="ex-name">${escapeHtml(e.title)}</div><div class="ex-meta">${e.sessions} sessions · ${fmtInt(e.volumeKg)} kg total</div></div>
        <div class="ex-meta">best ${e.bestWeightKg} kg · est. 1RM ${e.bestE1rmKg} kg</div>
      </div>`,
    )
    .join('');
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function loadWorkouts() {
  const data = await api(`/api/workouts?page=${state.page}&pageSize=20&q=${encodeURIComponent(state.query)}`);
  const el = $('workout-list');
  if (!data.workouts.length) {
    el.innerHTML = '<p class="fineprint">No workouts found.</p>';
  } else {
    el.innerHTML = data.workouts
      .map(
        (w) => `<div class="workout-item" data-id="${escapeHtml(w.id)}">
        <div class="workout-head">
          <span class="workout-title">${escapeHtml(w.title || 'Workout')}</span>
          <span class="workout-summary">${w.stats.sets} sets · ${fmtInt(w.stats.volumeKg)} kg${w.stats.durationMin ? ` · ${w.stats.durationMin} min` : ''}</span>
          <span class="workout-date">${fmtDateTime(w.start_time)}</span>
        </div>
        <div class="workout-detail">${renderWorkoutDetail(w)}</div>
      </div>`,
      )
      .join('');
    el.querySelectorAll('.workout-head').forEach((h) =>
      h.addEventListener('click', () => h.parentElement.classList.toggle('open')),
    );
  }
  $('page-info').textContent = `Page ${data.page} of ${data.pageCount} · ${data.total} workouts`;
  $('prev-page').disabled = data.page <= 1;
  $('next-page').disabled = data.page >= data.pageCount;
}

function renderWorkoutDetail(w) {
  return (w.exercises || [])
    .map((ex) => {
      const sets = (ex.sets || [])
        .map((s) => `<div class="set-line">${s.type !== 'normal' ? escapeHtml(s.type) + ' · ' : ''}${s.weight_kg != null ? escapeHtml(s.weight_kg) + ' kg × ' : ''}${escapeHtml(s.reps ?? 0)} reps${s.rpe ? ` · RPE ${escapeHtml(s.rpe)}` : ''}</div>`)
        .join('');
      return `<div class="exercise-block"><div class="ex-title">${escapeHtml(ex.title)}</div>${sets}</div>`;
    })
    .join('');
}

function renderMeasurements(measurements) {
  const el = $('measurements');
  if (!measurements?.length) {
    el.innerHTML = '<p class="fineprint">No body measurements logged yet.</p>';
    $('weight-chart').innerHTML = '';
    return;
  }
  const latest = measurements[0];
  const chips = Object.entries(latest)
    .filter(([k, v]) => k !== 'date' && v != null && typeof v === 'number')
    .slice(0, 8)
    .map(([k, v]) => `<div class="measure-chip"><div class="m-label">${escapeHtml(k.replace(/_/g, ' '))} · ${escapeHtml(latest.date)}</div><div class="m-value">${v}</div></div>`)
    .join('');
  el.innerHTML = chips;

  const series = measurements.filter((m) => m.weight_kg != null).slice(0, 60).reverse();
  const chart = $('weight-chart');
  if (series.length < 2) {
    chart.innerHTML = '';
    return;
  }
  const W = 520, H = 160, PAD = 28;
  const values = series.map((m) => m.weight_kg);
  const min = Math.min(...values) - 1;
  const max = Math.max(...values) + 1;
  const sx = (i) => PAD + (i / (series.length - 1)) * (W - PAD * 2);
  const sy = (v) => H - PAD - ((v - min) / (max - min)) * (H - PAD * 2);
  const points = series.map((m, i) => `${sx(i).toFixed(1)},${sy(m.weight_kg).toFixed(1)}`).join(' ');
  chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}">
    <polyline points="${points}" fill="none" stroke="#4ade80" stroke-width="2"/>
    ${series.map((m, i) => `<circle cx="${sx(i).toFixed(1)}" cy="${sy(m.weight_kg).toFixed(1)}" r="3" fill="#4ade80"><title>${escapeHtml(m.date)}: ${escapeHtml(m.weight_kg)} kg</title></circle>`).join('')}
    <text x="${PAD}" y="${H - 8}" font-size="10" fill="#9aa4b2">${escapeHtml(series[0].date)}</text>
    <text x="${W - PAD}" y="${H - 8}" font-size="10" fill="#9aa4b2" text-anchor="end">${escapeHtml(series[series.length - 1].date)}</text>
  </svg>`;
}

async function sync() {
  const btn = $('sync-btn');
  btn.disabled = true;
  $('sync-status').textContent = 'Syncing from Hevy…';
  try {
    const data = await api('/api/sync', { method: 'POST', body: '{}' });
    $('sync-status').textContent = `Synced ${data.syncedAt.slice(0, 19).replace('T', ' ')} (${data.mode}, ${data.workouts} workouts)`;
    state.overview = data.overview;
    renderAll(data.overview, null);
  } catch (err) {
    $('sync-status').textContent = `Sync failed: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
}

function renderAll(overview, measurements) {
  renderStats(overview);
  renderVolumeChart(overview.monthly);
  renderTopExercises(overview.topExercises);
  if (measurements) renderMeasurements(measurements);
  loadWorkouts();
}

function renderMarkdown(md) {
  let html = escapeHtml(md);
  html = html
    .replace(/^### (.*)$/gm, '<h3>$1</h3>')
    .replace(/^## (.*)$/gm, '<h3>$1</h3>')
    .replace(/^# (.*)$/gm, '<h3>$1</h3>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/^- (.*)$/gm, '<li>$1</li>')
    .replace(/^\d+\. (.*)$/gm, '<li>$1</li>')
    .replace(/(<li>[\s\S]*?<\/li>)/g, '<ul>$1</ul>')
    .replace(/<\/ul>\s*<ul>/g, '')
    .replace(/\n{2,}/g, '<br/><br/>')
    .replace(/\n/g, '<br/>');
  return html;
}

async function analyze() {
  const key = $('mistral-key').value.trim();
  const model = $('mistral-model').value.trim();
  const prompt = $('ai-prompt').value.trim();
  if (!key) return setAiStatus('Enter your Mistral API key first.');
  if (!prompt) return setAiStatus('Ask a question first.');
  localStorage.setItem('hh_mistral_key', key);
  localStorage.setItem('hh_mistral_model', model);
  const btn = $('analyze-btn');
  btn.disabled = true;
  setAiStatus('Analyzing…');
  $('ai-result').classList.remove('show');
  try {
    const data = await api('/api/analyze', {
      method: 'POST',
      body: JSON.stringify({ prompt, mistralKey: key, model }),
    });
    $('ai-result').innerHTML = renderMarkdown(data.answer);
    $('ai-result').classList.add('show');
    setAiStatus(`Done · ${data.model}`);
  } catch (err) {
    setAiStatus(`Error: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

function setAiStatus(msg) {
  $('ai-status').textContent = msg;
}

async function init() {
  $('mistral-key').value = localStorage.getItem('hh_mistral_key') || '';
  $('mistral-model').value = localStorage.getItem('hh_mistral_model') || '';

  $('sync-btn').addEventListener('click', sync);
  $('analyze-btn').addEventListener('click', analyze);
  $('prev-page').addEventListener('click', () => { state.page -= 1; loadWorkouts(); });
  $('next-page').addEventListener('click', () => { state.page += 1; loadWorkouts(); });
  let searchTimer;
  $('search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = e.target.value;
      state.page = 1;
      loadWorkouts();
    }, 300);
  });

  try {
    const me = await api('/api/me');
    $('username').textContent = me.username || 'Hevy user';
    if (me.profilePic && /^https:\/\//.test(me.profilePic)) {
      $('avatar').src = me.profilePic;
      $('avatar').classList.remove('hidden');
    }
    $('app').classList.remove('hidden');
    $('login-view').classList.add('hidden');
    const overview = await api('/api/overview');
    $('sync-status').textContent = overview.syncedAt
      ? `Last sync ${overview.syncedAt.slice(0, 19).replace('T', ' ')}`
      : '';
    state.overview = overview.overview;
    renderAll(overview.overview, overview.measurements);
  } catch {
    showLogin();
  }
}

init();
