const $ = (id) => document.getElementById(id);

let state = { page: 1, query: '', overview: null };

function showToast(msg, kind = 'info') {
  const region = $('toast-region');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  region.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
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

function fmtCompact(n) {
  n = Number(n || 0);
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return String(Math.round(n));
}

const PAGES = ['home', 'history', 'measurements', 'progress', 'ai'];

function showPage(name) {
  if (!PAGES.includes(name)) name = 'home';
  document.querySelectorAll('.nav-item').forEach((b) => {
    const active = b.dataset.page === name;
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('hidden', p.id !== `page-${name}`));
  if (name === 'history') loadWorkouts();
  if (name === 'progress') loadProgress();
  if (location.hash !== `#${name}`) history.pushState(null, '', `#${name}`);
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
  const W = 720, H = 230, PL = 48, PR = 12, PT = 20, PB = 32;
  const iw = W - PL - PR, ih = H - PT - PB;
  const max = Math.max(...data.map((d) => d.volumeKg), 1);
  const bw = iw / data.length;
  const grid = [0, 0.5, 1]
    .map((t) => {
      const y = PT + ih - t * ih;
      const v = max * t;
      return `<line x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
        <text x="${PL - 8}" y="${(y + 3).toFixed(1)}" font-size="10" fill="#626b7d" text-anchor="end">${fmtCompact(v)}</text>`;
    })
    .join('');
  const bars = data
    .map((d, i) => {
      const h = Math.max(2, (d.volumeKg / max) * ih);
      const x = PL + i * bw + bw * 0.15;
      const y = PT + ih - h;
      const w = bw * 0.7;
      const cx = (x + w / 2).toFixed(1);
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="#7c9bff"><title>${escapeHtml(d.month)}: ${fmtInt(d.volumeKg)} kg, ${d.workouts} workouts</title></rect>
        <text x="${cx}" y="${(y - 5).toFixed(1)}" font-size="9.5" fill="#98a1b3" text-anchor="middle">${fmtCompact(d.volumeKg)}</text>
        <text x="${cx}" y="${H - 16}" font-size="10" fill="#98a1b3" text-anchor="middle">${escapeHtml(d.month.slice(5))}</text>`;
    })
    .join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
    ${grid}${bars}
    <text x="14" y="${(PT + ih / 2).toFixed(1)}" font-size="10" fill="#626b7d" text-anchor="middle" transform="rotate(-90 14 ${(PT + ih / 2).toFixed(1)})">Volume (kg)</text>
    <text x="${(PL + iw / 2).toFixed(1)}" y="${H - 3}" font-size="10" fill="#626b7d" text-anchor="middle">Month</text>
  </svg>`;
}

function renderTopExercises(list) {
  const el = $('top-exercises');
  if (!list?.length) {
    el.innerHTML = emptyState('No exercises yet — sync to load your history.');
    return;
  }
  el.innerHTML = list
    .map(
      (e) => `<div class="exercise-row exercise-row-col">
        <div class="ex-name">${escapeHtml(e.title)}</div>
        <div class="ex-meta">${e.sessions} sessions · ${fmtInt(e.volumeKg)} kg total</div>
        <div class="ex-meta">best ${e.bestWeightKg} kg · est. 1RM ${e.bestE1rmKg} kg</div>
      </div>`,
    )
    .join('');
}

async function loadRecent() {
  const el = $('recent-workouts');
  try {
    const data = await api('/api/workouts?page=1&pageSize=5&q=');
    if (!data.workouts.length) {
      el.innerHTML = emptyState('No workouts yet — press Sync to load your history.');
      return;
    }
    el.innerHTML = data.workouts
      .map(
        (w) => `<a class="recent-item" href="#history">
          <span class="recent-title">${escapeHtml(w.title || 'Workout')}</span>
          <span class="recent-meta">${w.stats.sets} sets · ${fmtInt(w.stats.volumeKg)} kg${w.stats.durationMin ? ` · ${w.stats.durationMin} min` : ''}</span>
          <span class="recent-date">${fmtDateTime(w.start_time)}</span>
        </a>`,
      )
      .join('');
  } catch {
    el.innerHTML = emptyState('Sync your data to see your recent workouts.');
  }
}



function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function loadWorkouts() {
  const el = $('workout-list');
  const prev = $('prev-page');
  const next = $('next-page');
  prev.disabled = true;
  next.disabled = true;
  el.innerHTML = '<div class="skeleton sk-200"></div>';
  let data;
  try {
    data = await api(`/api/workouts?page=${state.page}&pageSize=20&q=${encodeURIComponent(state.query)}`);
  } catch (err) {
    el.innerHTML = emptyState(`Could not load workouts: ${err.message}`);
    $('page-info').textContent = '';
    return;
  }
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

function rpeCell(rpe) {
  if (rpe == null || rpe === '') return '—';
  const v = Math.min(10, Math.max(6, Math.round(Number(rpe) || 6)));
  return `<div class="rpe-bar rpe-${v}" title="RPE ${v}"><div class="rpe-fill"></div><span class="rpe-num">${v}</span></div>`;
}

function renderWorkoutDetail(w) {
  return (w.exercises || [])
    .map((ex) => {
      const rows = (ex.sets || [])
        .map((s, i) => {
          const badge = s.type && s.type !== 'normal' ? ` <span class="set-type">${escapeHtml(s.type)}</span>` : '';
          return `<tr>
            <td>${i + 1}${badge}</td>
            <td>${s.weight_kg != null ? escapeHtml(s.weight_kg) + ' kg' : '—'}</td>
            <td>${escapeHtml(s.reps ?? 0)}</td>
            <td>${rpeCell(s.rpe)}</td>
          </tr>`;
        })
        .join('');
      return `<div class="exercise-block">
        <div class="ex-title">${escapeHtml(ex.title)}</div>
        <table class="set-table">
          <thead><tr><th>Set</th><th>Weight</th><th>Reps</th><th>RPE</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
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
    .filter(([k, v]) => k !== 'date' && k !== 'id' && v != null && typeof v === 'number')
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
  const W = 720, H = 200, PL = 48, PR = 12, PT = 14, PB = 30;
  const iw = W - PL - PR, ih = H - PT - PB;
  const values = series.map((m) => m.weight_kg);
  const min = Math.min(...values) - 1;
  const max = Math.max(...values) + 1;
  const sx = (i) => PL + (i / (series.length - 1)) * iw;
  const sy = (v) => PT + ih - ((v - min) / (max - min)) * ih;
  const points = series.map((m, i) => `${sx(i).toFixed(1)},${sy(m.weight_kg).toFixed(1)}`).join(' ');
  const grid = [0, 0.5, 1]
    .map((t) => {
      const y = PT + ih - t * ih;
      return `<line x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
        <text x="${PL - 8}" y="${(y + 3).toFixed(1)}" font-size="10" fill="#626b7d" text-anchor="end">${(min + t * (max - min)).toFixed(1)}</text>`;
    })
    .join('');
  chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
    ${grid}
    <polyline points="${points}" fill="none" stroke="#4ade80" stroke-width="2"/>
    ${series.map((m, i) => `<circle class="chart-dot" data-tip="${escapeHtml(m.date)}: ${escapeHtml(m.weight_kg)} kg" cx="${sx(i).toFixed(1)}" cy="${sy(m.weight_kg).toFixed(1)}" r="4" fill="#4ade80"><title>${escapeHtml(m.date)}: ${escapeHtml(m.weight_kg)} kg</title></circle>`).join('')}
    <text x="${PL}" y="${H - 16}" font-size="10" fill="#98a1b3">${escapeHtml(series[0].date)}</text>
    <text x="${W - PR}" y="${H - 16}" font-size="10" fill="#98a1b3" text-anchor="end">${escapeHtml(series[series.length - 1].date)}</text>
    <text x="14" y="${(PT + ih / 2).toFixed(1)}" font-size="10" fill="#626b7d" text-anchor="middle" transform="rotate(-90 14 ${(PT + ih / 2).toFixed(1)})">Weight (kg)</text>
    <text x="${(PL + iw / 2).toFixed(1)}" y="${H - 3}" font-size="10" fill="#626b7d" text-anchor="middle">Date</text>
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
  box.innerHTML = chips.join('');

  const series = w.series;
  const chart = $('weight-progress-chart');
  const W = 720, H = 210, PL = 48, PR = 12, PT = 14, PB = 30;
  const iw = W - PL - PR, ih = H - PT - PB;
  const values = series.map((s) => s.weightKg);
  const min = Math.min(...values) - 1;
  const max = Math.max(...values) + 1;
  const x0 = series.length - 1;
  const sx = (i) => PL + (i / Math.max(1, x0 + 12)) * iw;
  const sy = (v) => PT + ih - ((v - min) / (max - min)) * ih;
  const pts = series.map((s, i) => `${sx(i).toFixed(1)},${sy(s.weightKg).toFixed(1)}`).join(' ');
  const lastX = sx(series.length - 1), lastY = sy(series[series.length - 1].weightKg);
  const projEndX = sx(x0 + 12);
  const projEndY = lastY - ((w.trend.slopeKgPerWeek / 7) * 12) / (max - min) * ih;
  const grid = [0, 0.5, 1]
    .map((t) => {
      const y = PT + ih - t * ih;
      return `<line x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
        <text x="${PL - 8}" y="${(y + 3).toFixed(1)}" font-size="10" fill="#626b7d" text-anchor="end">${(min + t * (max - min)).toFixed(1)}</text>`;
    })
    .join('');
  chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
    ${grid}
    <polyline points="${pts}" fill="none" stroke="#4ade80" stroke-width="2"/>
    <line x1="${lastX.toFixed(1)}" y1="${lastY.toFixed(1)}" x2="${projEndX.toFixed(1)}" y2="${projEndY.toFixed(1)}" stroke="#fbbf24" stroke-width="2" stroke-dasharray="5 4"/>
    ${series.map((s, i) => `<circle class="chart-dot" data-tip="${escapeHtml(s.date)}: ${s.weightKg} kg" cx="${sx(i).toFixed(1)}" cy="${sy(s.weightKg).toFixed(1)}" r="4" fill="#4ade80"><title>${escapeHtml(s.date)}: ${s.weightKg} kg</title></circle>`).join('')}
    <text x="${PL}" y="${H - 16}" font-size="10" fill="#98a1b3">${escapeHtml(series[0].date)}</text>
    <text x="${W - PR}" y="${H - 16}" font-size="10" fill="#fbbf24" text-anchor="end">+12w projection</text>
    <text x="14" y="${(PT + ih / 2).toFixed(1)}" font-size="10" fill="#626b7d" text-anchor="middle" transform="rotate(-90 14 ${(PT + ih / 2).toFixed(1)})">Weight (kg)</text>
    <text x="${(PL + iw / 2).toFixed(1)}" y="${H - 3}" font-size="10" fill="#626b7d" text-anchor="middle">Date</text>
  </svg>`;
}

function renderExerciseProgress(list) {
  const el = $('exercise-progress');
  if (!list?.length) {
    el.innerHTML = emptyState('No exercise data yet — sync to load progress.');
    return;
  }
  el.innerHTML = list
    .map((e, idx) => {
      const slope = e.slopeKgPerWeek == null ? 'insufficient data' : `${e.slopeKgPerWeek > 0 ? '+' : ''}${e.slopeKgPerWeek} kg/wk${e.r2 != null ? ` (R² ${e.r2})` : ''}`;
      const milestone = e.weeksToNext5kg != null ? `~${e.weeksToNext5kg}w to +5 kg est. 1RM` : '';
      const proj = (e.projection ?? []).map((p) => `<span class="proj-chip">+${p.weeks}w <strong>${p.e1rmKg} kg</strong></span>`).join('');
      return `<div class="progress-card" data-idx="${idx}">
        <div class="pc-head" role="button" tabindex="0" aria-label="Expand history graph">
          <div><div class="ex-name">${escapeHtml(e.title)}</div><div class="ex-meta">${e.sessions} sessions · last ${escapeHtml(e.lastDone ?? '—')}</div></div>
          <span class="chevron">›</span>
        </div>
        <div class="pc-stats">
          <div class="pc-stat"><span class="pc-label">Est. 1RM now</span><span class="pc-value">${e.currentE1rmKg} kg</span></div>
          <div class="pc-stat"><span class="pc-label">Heaviest ever</span><span class="pc-value">${e.bestWeightKg ?? e.bestE1rmKg} kg</span></div>
          <div class="pc-stat"><span class="pc-label">Best set</span><span class="pc-value">${e.bestSet ? `${escapeHtml(e.bestSet.weightKg)} kg × ${escapeHtml(e.bestSet.reps)}` : '—'}</span></div>
          <div class="pc-stat"><span class="pc-label">Rate</span><span class="pc-value">${escapeHtml(slope)}</span></div>
        </div>
        ${proj ? `<div class="pc-proj">${proj}</div>` : ''}
        <div class="pc-goal">${escapeHtml(e.recommendation ?? '')}${milestone ? ` · ${escapeHtml(milestone)}` : ''}</div>
        <div class="pc-chart chart hidden"></div>
      </div>`;
    })
    .join('');
  el.querySelectorAll('.progress-card').forEach((card) => {
    const e = list[Number(card.dataset.idx)];
    const toggle = () => {
      const open = card.classList.toggle('open');
      const chartBox = card.querySelector('.pc-chart');
      chartBox.classList.toggle('hidden', !open);
      if (open && !chartBox.dataset.rendered) {
        renderExerciseChart(chartBox, e);
        chartBox.dataset.rendered = '1';
      }
    };
    card.querySelector('.pc-head').addEventListener('click', toggle);
    card.querySelector('.pc-head').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        toggle();
      }
    });
  });
}

function renderExerciseChart(el, e) {
  const series = (e.weightSeries?.length ? e.weightSeries : e.series || []).map((s) => ({ date: s.date, v: s.weightKg ?? s.e1rmKg }));
  if (series.length < 2) {
    el.innerHTML = emptyState('Not enough sessions yet to chart this exercise.');
    return;
  }
  const slope = e.weightSlopeKgPerWeek ?? e.slopeKgPerWeek;
  const W = 720, H = 210, PL = 48, PR = 12, PT = 14, PB = 30;
  const iw = W - PL - PR, ih = H - PT - PB;
  const t = (s) => new Date(s.date + 'T00:00:00Z').getTime() / 86400000;
  const t0 = t(series[0]);
  const tLast = t(series[series.length - 1]);
  const span = Math.max(1, tLast - t0 + 84);
  const values = series.map((s) => s.v);
  const min = Math.min(...values) - 1;
  const max = Math.max(...values) + 1;
  const sx = (i) => PL + ((t(series[i]) - t0) / span) * iw;
  const sy = (v) => PT + ih - ((v - min) / (max - min)) * ih;
  const pts = series.map((s, i) => `${sx(i).toFixed(1)},${sy(s.v).toFixed(1)}`).join(' ');
  const lastX = sx(series.length - 1), lastY = sy(series[series.length - 1].v);
  const projEndX = PL + iw;
  const projEndY = slope != null ? lastY - ((slope / 7) * 84) / (max - min) * ih : lastY;
  const grid = [0, 0.5, 1]
    .map((k) => {
      const y = PT + ih - k * ih;
      return `<line x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
        <text x="${PL - 8}" y="${(y + 3).toFixed(1)}" font-size="10" fill="#626b7d" text-anchor="end">${(min + k * (max - min)).toFixed(1)}</text>`;
    })
    .join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
    ${grid}
    <polyline points="${pts}" fill="none" stroke="#7c9bff" stroke-width="2"/>
    ${slope != null ? `<line x1="${lastX.toFixed(1)}" y1="${lastY.toFixed(1)}" x2="${projEndX.toFixed(1)}" y2="${projEndY.toFixed(1)}" stroke="#fbbf24" stroke-width="2" stroke-dasharray="5 4"/>` : ''}
    ${series.map((s, i) => `<circle class="chart-dot" cx="${sx(i).toFixed(1)}" cy="${sy(s.v).toFixed(1)}" r="4" fill="#7c9bff"><title>${escapeHtml(s.date)}: ${s.v} kg</title></circle>`).join('')}
    <text x="${PL}" y="${H - 16}" font-size="10" fill="#98a1b3">${escapeHtml(series[0].date)}</text>
    <text x="${W - PR}" y="${H - 16}" font-size="10" fill="#fbbf24" text-anchor="end">${escapeHtml(series[series.length - 1].date)} +12w</text>
    <text x="14" y="${(PT + ih / 2).toFixed(1)}" font-size="10" fill="#626b7d" text-anchor="middle" transform="rotate(-90 14 ${(PT + ih / 2).toFixed(1)})">Weight (kg)</text>
    <text x="${(PL + iw / 2).toFixed(1)}" y="${H - 3}" font-size="10" fill="#626b7d" text-anchor="middle">Date</text>
  </svg>`;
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
  loadRecent();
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

const chatHistory = [];

function appendChatMsg(role, content) {
  const log = $('chat-log');
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  if (role === 'assistant') el.innerHTML = content ? renderMarkdown(content) : '<span class="thinking">Thinking…</span>';
  else el.textContent = content;
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return el;
}

async function sendChat() {
  const key = $('mistral-key').value.trim();
  const model = $('mistral-model').value.trim();
  const prompt = $('ai-prompt').value.trim();
  if (!key) return setAiStatus('Enter your Mistral API key first (API key section above).');
  if (!prompt) return setAiStatus('Type a message first.');
  localStorage.setItem('hh_mistral_key', key);
  localStorage.setItem('hh_mistral_model', model);
  const btn = $('analyze-btn');
  const input = $('ai-prompt');
  btn.disabled = true;
  input.disabled = true;
  setAiStatus(`Streaming · ${model}…`);
  appendChatMsg('user', prompt);
  input.value = '';
  chatHistory.push({ role: 'user', content: prompt });
  const bubble = appendChatMsg('assistant', '');
  let full = '';
  try {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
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
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        for (const line of raw.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          try {
            const chunk = JSON.parse(data);
            if (chunk.error) throw new Error(chunk.error);
            if (typeof chunk.delta === 'string' && chunk.delta) {
              if (full === '' && bubble.querySelector('.thinking')) bubble.textContent = '';
              full += chunk.delta;
              bubble.textContent = full;
              $('chat-log').scrollTop = $('chat-log').scrollHeight;
            }
          } catch (err) {
            if (err.message !== '[DONE]') throw err;
          }
        }
      }
    }
    bubble.innerHTML = renderMarkdown(full) || '<em>Empty response.</em>';
    chatHistory.push({ role: 'assistant', content: full });
    setAiStatus(`Done · ${model}`);
  } catch (err) {
    bubble.textContent = `Error: ${err.message}`;
    bubble.classList.add('error');
    setAiStatus('Failed');
    showToast(`Analysis failed: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    input.disabled = false;
    input.focus();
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
  const modelSel = $('mistral-model');
  const savedModel = localStorage.getItem('hh_mistral_model');
  if (savedModel) {
    if (![...modelSel.options].some((o) => o.value === savedModel)) {
      const opt = document.createElement('option');
      opt.value = savedModel;
      opt.textContent = savedModel;
      modelSel.appendChild(opt);
    }
    modelSel.value = savedModel;
  }
  modelSel.addEventListener('change', () => localStorage.setItem('hh_mistral_model', modelSel.value));

  document.querySelectorAll('.nav-item').forEach((b) => b.addEventListener('click', () => showPage(b.dataset.page)));
  window.addEventListener('hashchange', () => showPage(location.hash.replace('#', '')));
  showPage(location.hash.replace('#', ''));

  $('sync-btn').addEventListener('click', sync);
  $('analyze-btn').addEventListener('click', sendChat);
  $('new-chat-btn').addEventListener('click', () => {
    chatHistory.length = 0;
    $('chat-log').innerHTML = '';
    setAiStatus('');
    $('ai-prompt').focus();
  });
  $('ai-prompt').addEventListener('keydown', (e) => {
    const finePointer = window.matchMedia?.('(pointer: fine)').matches;
    if (e.key === 'Enter' && !e.shiftKey && finePointer) {
      e.preventDefault();
      sendChat();
    }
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
    $('avatar-fallback').classList.add('hidden');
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
