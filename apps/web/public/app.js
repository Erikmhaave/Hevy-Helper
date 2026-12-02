const $ = (id) => document.getElementById(id);

let state = { page: 1, query: '', overview: null };

function showToast(msg, kind = 'info') {
  const region = $('toast-region');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  region.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.3s';
    setTimeout(() => el.remove(), 320);
  }, 4200);
}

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

function emptyState(msg) {
  return `<div class="empty">${escapeHtml(msg)}</div>`;
}

function renderVolumeChart(monthly) {
  const el = $('volume-chart');
  const data = (monthly || []).slice(-12);
  if (!data.length) {
    el.innerHTML = emptyState('Sync your Hevy data to see your monthly volume.');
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
    el.innerHTML = emptyState('No exercises yet — sync to load your history.');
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
    el.innerHTML = emptyState(state.query ? `No workouts match “${state.query}”.` : 'No workouts yet — press Sync to load your history.');
  } else {
    el.innerHTML = data.workouts
      .map(
        (w) => `<div class="workout-item" data-id="${escapeHtml(w.id)}">
        <div class="workout-head" role="button" tabindex="0" aria-label="Toggle workout details">
          <span class="workout-title">${escapeHtml(w.title || 'Workout')}</span>
          <span class="workout-summary">${w.stats.sets} sets · ${fmtInt(w.stats.volumeKg)} kg${w.stats.durationMin ? ` · ${w.stats.durationMin} min` : ''}</span>
          <span class="workout-date">${fmtDateTime(w.start_time)}</span>
          <span class="chevron">›</span>
        </div>
        <div class="workout-detail">${renderWorkoutDetail(w)}</div>
      </div>`,
      )
      .join('');
    el.querySelectorAll('.workout-head').forEach((h) => {
      const toggle = () => h.parentElement.classList.toggle('open');
      h.addEventListener('click', toggle);
      h.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      });
    });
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
    el.innerHTML = emptyState('No body measurements logged in Hevy yet.');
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

function renderWeightProgress(w) {
  const box = $('weight-progress');
  if (!w || w.entries < 2) {
    box.innerHTML = emptyState('Log at least two body-weight entries in Hevy to see the trend.');
    $('weight-progress-chart').innerHTML = '';
    return;
  }
  const delta = w.calorieDeltaPerDay;
  const label = w.classification === 'deficit' ? 'deficit' : w.classification === 'surplus' ? 'surplus' : 'maintenance';
  const sign = delta > 0 ? '+' : '';
  const chips = [
    `<div class="measure-chip"><div class="m-label">Trend</div><div class="m-value">${w.trend.slopeKgPerWeek > 0 ? '+' : ''}${w.trend.slopeKgPerWeek} kg/week</div></div>`,
    `<div class="measure-chip"><div class="m-label">Total change</div><div class="m-value">${w.trend.changeKg > 0 ? '+' : ''}${w.trend.changeKg} kg / ${w.trend.spanDays}d</div></div>`,
    `<div class="measure-chip"><div class="m-label">Energy balance</div><div class="m-value">${sign}${delta} kcal/day ${label}</div></div>`,
    ...(w.projection ?? []).map((p) => `<div class="measure-chip"><div class="m-label">Projected +${p.weeks}w</div><div class="m-value">${p.weightKg} kg</div></div>`),
  ];
  box.innerHTML = chips.join('') + '<p class="progress-note">Energy equivalent ≈ 7,700 kcal per kg of body-weight change (Wishnofsky 1958; dynamic models, Hall et al. 2011, show short-term change is mostly water/glycogen). Projection is a linear fit of your logged weights — an estimate, not a guarantee.</p>';

  const series = w.series;
  const chart = $('weight-progress-chart');
  const W = 520, H = 180, PAD = 30;
  const values = series.map((s) => s.weightKg);
  const min = Math.min(...values) - 1;
  const max = Math.max(...values) + 1;
  const x0 = series.length - 1;
  const sx = (i) => PAD + (i / Math.max(1, x0 + 12)) * (W - PAD * 2);
  const sy = (v) => H - PAD - ((v - min) / (max - min)) * (H - PAD * 2);
  const pts = series.map((s, i) => `${sx(i).toFixed(1)},${sy(s.weightKg).toFixed(1)}`).join(' ');
  const lastX = sx(series.length - 1), lastY = sy(series[series.length - 1].weightKg);
  const projEndX = sx(x0 + 12);
  const projEndY = lastY - ((w.trend.slopeKgPerWeek / 7) * 12) / (max - min) * (H - PAD * 2);
  chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}">
    <polyline points="${pts}" fill="none" stroke="#4ade80" stroke-width="2"/>
    <line x1="${lastX.toFixed(1)}" y1="${lastY.toFixed(1)}" x2="${projEndX.toFixed(1)}" y2="${projEndY.toFixed(1)}" stroke="#fbbf24" stroke-width="2" stroke-dasharray="5 4"/>
    ${series.map((s, i) => `<circle cx="${sx(i).toFixed(1)}" cy="${sy(s.weightKg).toFixed(1)}" r="3" fill="#4ade80"><title>${escapeHtml(s.date)}: ${s.weightKg} kg</title></circle>`).join('')}
    <text x="${PAD}" y="${H - 8}" font-size="10" fill="#9aa4b2">${escapeHtml(series[0].date)}</text>
    <text x="${W - PAD}" y="${H - 8}" font-size="10" fill="#fbbf24" text-anchor="end">+12w projection</text>
  </svg>`;
}

function renderExerciseProgress(list) {
  const el = $('exercise-progress');
  if (!list?.length) {
    el.innerHTML = emptyState('No exercise data yet — sync to load progress.');
    return;
  }
  el.innerHTML = list
    .map((e) => {
      const proj = (e.projection ?? []).map((p) => `+${p.weeks}w: ${p.e1rmKg} kg`).join(' · ');
      const slope = e.slopeKgPerWeek == null ? 'insufficient data' : `${e.slopeKgPerWeek > 0 ? '+' : ''}${e.slopeKgPerWeek} kg/week (R² ${e.r2})`;
      const milestone = e.weeksToNext5kg != null ? `~${e.weeksToNext5kg} weeks to +5 kg est. 1RM at current rate` : 'not enough trend yet';
      return `<div class="exercise-row exercise-row-stacked">
        <div class="exercise-row-meta"><div class="ex-name">${escapeHtml(e.title)}</div><div class="ex-meta">${e.sessions} sessions · last ${escapeHtml(e.lastDone ?? '—')}</div></div>
        <div class="ex-meta">est. 1RM now <strong>${e.currentE1rmKg} kg</strong> (best ever ${e.bestE1rmKg} kg) · best set ${e.bestSet ? `${escapeHtml(e.bestSet.weightKg)} kg × ${escapeHtml(e.bestSet.reps)}` : '—'}</div>
        <div class="ex-meta">rate: ${escapeHtml(slope)} · ${escapeHtml(milestone)}</div>
        <div class="ex-meta">projection: ${escapeHtml(proj || '—')}</div>
        <div class="ex-meta">${escapeHtml(e.recommendation ?? '')}</div>
      </div>`;
    })
    .join('') + '<p class="progress-note">Est. 1RM = mean of Epley (1985), Brzycki (1993) and Lombardi (1989) formulas, valid ≤12 reps (LeSuer et al. 1997, JSCR); individual error can be ±10%. Projections are linear fits of your own history.</p>';
}

async function loadProgress() {
  try {
    const p = await api('/api/progress');
    renderWeightProgress(p.weight);
    renderExerciseProgress(p.exercises);
  } catch {
    $('weight-progress').innerHTML = emptyState('Sync your data to load progress.');
  }
}

async function sync() {
  const btn = $('sync-btn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Syncing…';
  $('sync-status').textContent = 'Syncing from Hevy…';
  try {
    const data = await api('/api/sync', { method: 'POST', body: '{}' });
    $('sync-status').textContent = `Synced ${data.syncedAt.slice(0, 19).replace('T', ' ')} (${data.mode}, ${data.workouts} workouts)`;
    state.overview = data.overview;
    renderAll(data.overview, null);
    loadProgress();
    showToast(`Synced ${data.workouts} workouts (${data.mode})`, 'success');
  } catch (err) {
    $('sync-status').textContent = 'Sync failed';
    showToast(`Sync failed: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '⟳ Sync';
  }
}

function renderAll(overview, measurements) {
  renderStats(overview);
  renderVolumeChart(overview.monthly);
  renderTopExercises(overview.topExercises);
  if (measurements) renderMeasurements(measurements);
  loadWorkouts();
  loadProgress();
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
  btn.innerHTML = '<span class="spinner"></span> Analyzing…';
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
    showToast('Analysis ready', 'success');
  } catch (err) {
    setAiStatus('Failed');
    showToast(`Analysis failed: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Analyze with Mistral';
  }
}

function setAiStatus(msg) {
  $('ai-status').textContent = msg;
}

async function init() {
  const authError = new URLSearchParams(location.search).get('auth_error');
  if (authError) {
    showToast(authError, 'error');
    history.replaceState(null, '', '/');
  }
  $('mistral-key').value = localStorage.getItem('hh_mistral_key') || '';
  $('mistral-model').value = localStorage.getItem('hh_mistral_model') || '';

  $('sync-btn').addEventListener('click', sync);
  $('analyze-btn').addEventListener('click', analyze);
  $('ai-prompt').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') analyze();
  });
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

  let me;
  try {
    me = await api('/api/me');
  } catch {
    showLogin();
    return;
  }
  $('username').textContent = me.username || 'Hevy user';
  if (me.profilePic && /^https:\/\//.test(me.profilePic)) {
    $('avatar').src = me.profilePic;
    $('avatar').classList.remove('hidden');
  }
  $('app').classList.remove('hidden');
  $('login-view').classList.add('hidden');
  try {
    const overview = await api('/api/overview');
    $('sync-status').textContent = overview.syncedAt
      ? `Last sync ${overview.syncedAt.slice(0, 19).replace('T', ' ')}`
      : '';
    state.overview = overview.overview;
    renderAll(overview.overview, overview.measurements);
  } catch {
    renderAll({ totalWorkouts: 0, totalVolumeKg: 0, totalSets: 0, workoutsThisMonth: 0, volumeThisMonthKg: 0, currentStreakDays: 0, monthly: [], topExercises: [] }, null);
    showToast('Press Sync to load your Hevy data', 'info');
  }
}

init();
