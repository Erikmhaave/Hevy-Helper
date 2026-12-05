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

const PAGES = ['home', 'history', 'exercises', 'measurements', 'progress', 'ai'];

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
  if (name === 'exercises') loadExerciseBrowser();
  if (name === 'progress') loadProgress();
  if (name === 'ai') loadAiPreview();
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

function fmtHours(min) {
  if (!min) return '—';
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h ? `${fmtInt(h)}h ${m}m` : `${m}m`;
}

function renderStats(o) {
  const since = o.firstWorkout ? `since ${fmtDate(o.firstWorkout)}` : '';
  const stats = [
    { label: 'Workouts', value: fmtInt(o.totalWorkouts), sub: since },
    { label: 'Total volume', value: `${fmtCompact(o.totalVolumeKg)} kg`, sub: `${fmtInt(o.totalSets)} sets · ${fmtInt(o.totalReps)} reps` },
    { label: 'This month', value: o.workoutsThisMonth, sub: `${fmtCompact(o.volumeThisMonthKg)} kg volume` },
    { label: 'Current streak', value: `${o.currentStreakDays} d`, sub: `longest: ${o.longestStreakDays} d` },
    { label: 'Total time', value: fmtHours(o.totalMinutes), sub: `avg ${fmtHours(o.avgDurationMin)} / session` },
    { label: 'Frequency (6 mo)', value: `${o.workoutsPerWeek}/wk`, sub: `${o.consistencyPct}% of weeks trained (all time)` },
    { label: 'Avg RPE', value: o.avgRpe ?? '—', sub: 'across all working sets' },
    { label: 'Last workout', value: o.lastWorkout ? fmtDate(o.lastWorkout) : '—', sub: o.currentStreakDays ? 'streak alive' : 'start a new streak' },
  ];
  $('stat-grid').innerHTML = stats
    .map((s) => `<div class="stat"><div class="label">${s.label}</div><div class="value">${s.value}</div><div class="sub">${s.sub}</div></div>`)
    .join('');
}

function renderWeekdayChart(weekdays) {
  const el = $('weekday-chart');
  const data = weekdays ?? [];
  if (!data.length) {
    el.innerHTML = emptyState('Sync to see which days you train most.');
    return;
  }
  const W = 720, H = 230, PL = 48, PR = 12, PT = 20, PB = 32;
  const iw = W - PL - PR, ih = H - PT - PB;
  const max = Math.max(...data.map((d) => d.count), 1);
  const bw = iw / data.length;
  const bars = data
    .map((d, i) => {
      const h = Math.max(2, (d.count / max) * ih);
      const x = PL + i * bw + bw * 0.15;
      const y = PT + ih - h;
      const w = bw * 0.7;
      const cx = x + w / 2;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="#4ade80"><title>${d.label}: ${d.count} workouts</title></rect>
        <text x="${cx.toFixed(1)}" y="${(y - 5).toFixed(1)}" font-size="10.5" fill="#98a1b3" text-anchor="middle">${d.count}</text>
        <text x="${cx.toFixed(1)}" y="${H - 16}" font-size="11" fill="#98a1b3" text-anchor="middle">${d.label}</text>`;
    })
    .join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}">${bars}</svg>`;
}

async function loadRecords() {
  const el = $('records-list');
  try {
    const data = await api('/api/records');
    if (!data.records.length) {
      el.innerHTML = emptyState('No PRs yet — sync and start lifting.');
      return;
    }
    el.innerHTML = data.records
      .map((r) => {
        const what =
          r.type === 'weight' ? `new best weight ${r.value} kg × ${r.reps}`
          : r.type === 'reps' ? `new best reps ${r.value} × ${r.weightKg} kg`
          : `new best est. 1RM ${r.value} kg (${r.weightKg} kg × ${r.reps})`;
        return `<div class="recent-item"><span class="recent-title">${escapeHtml(r.exercise)}</span><span class="recent-meta">${escapeHtml(what)}</span><span class="recent-date">${fmtDate(r.date)}</span></div>`;
      })
      .join('');
  } catch {
    el.innerHTML = emptyState('Sync your data to see your PRs.');
  }
}

function emptyState(msg) {
  return `<div class="empty">${escapeHtml(msg)}</div>`;
}

function est1rm(weightKg, reps) {
  const w = Number(weightKg) || 0;
  const r = Number(reps) || 0;
  if (!(w > 0) || r < 1 || r > 12) return null;
  const epley = w * (1 + r / 30);
  const brzycki = (w * 36) / (37 - r);
  const lombardi = w * Math.pow(r, 0.1);
  return Math.round(((epley + brzycki + lombardi) / 3) * 10) / 10;
}

const exState = { query: '', sort: 'volume', list: null };

async function loadExerciseBrowser(force = false) {
  const el = $('exercise-browser');
  if (!force && exState.list) return renderExerciseCards();
  el.innerHTML = '<div class="skeleton sk-200"></div>';
  try {
    const data = await api('/api/exercises');
    exState.list = data.exercises ?? [];
  } catch (err) {
    el.innerHTML = emptyState(`Could not load exercises: ${err.message}`);
    return;
  }
  renderExerciseCards();
}

function sortExercises(list) {
  const sorted = [...list];
  switch (exState.sort) {
    case 'sessions': sorted.sort((a, b) => b.sessions - a.sessions); break;
    case 'bestWeight': sorted.sort((a, b) => (b.bestWeightKg || 0) - (a.bestWeightKg || 0)); break;
    case 'bestE1rm': sorted.sort((a, b) => (b.bestE1rmKg || 0) - (a.bestE1rmKg || 0)); break;
    case 'recent': sorted.sort((a, b) => (b.lastDone || '').localeCompare(a.lastDone || '')); break;
    case 'trend': sorted.sort((a, b) => (b.trendSlopeKgPerWeek ?? -99) - (a.trendSlopeKgPerWeek ?? -99)); break;
    default: sorted.sort((a, b) => b.volumeKg - a.volumeKg);
  }
  return sorted;
}

function renderExerciseCards() {
  const el = $('exercise-browser');
  const q = exState.query.toLowerCase();
  const list = sortExercises(exState.list ?? []).filter((e) => !q || (e.title || '').toLowerCase().includes(q));
  if (!list.length) {
    el.innerHTML = emptyState(exState.query ? `No exercises match “${exState.query}”.` : 'No exercises yet — sync to load your history.');
    return;
  }
  el.innerHTML = list
    .map(
      (e) => `<div class="ex-card" data-key="${escapeHtml(e.key)}" data-open="0">
        <div class="ex-card-head" role="button" tabindex="0" aria-label="Expand exercise details">
          <div class="ex-card-title">
            <span class="ex-name">${escapeHtml(e.title)}</span>
            ${e.plateaued ? '<span class="plateau-flag" title="No meaningful est. 1RM progress in the last 6 sessions">plateau</span>' : ''}
          </div>
          <div class="ex-card-meta">
            <span>${e.sessions} sessions · ${e.frequencyPerWeek}/wk (6 mo)</span>
            <span>${fmtInt(e.sets)} sets · ${fmtInt(e.reps)} reps</span>
            <span>${fmtInt(e.volumeKg)} kg total</span>
            <span>best ${e.bestWeightKg} kg</span>
            <span>est. 1RM ${e.bestE1rmKg} kg</span>
            <span>last ${fmtDate(e.lastDone)}</span>
          </div>
          <span class="chevron">›</span>
        </div>
        <div class="ex-card-body hidden"><div class="skeleton sk-120"></div></div>
      </div>`,
    )
    .join('');
  el.querySelectorAll('.ex-card-head').forEach((head) => {
    const toggle = async () => {
      const card = head.parentElement;
      const body = card.querySelector('.ex-card-body');
      if (card.dataset.open === '1') {
        card.dataset.open = '0';
        body.classList.add('hidden');
        return;
      }
      card.dataset.open = '1';
      body.classList.remove('hidden');
      if (!body.dataset.loaded) {
        try {
          const detail = await api(`/api/exercises/detail?key=${encodeURIComponent(card.dataset.key)}`);
          renderExerciseDetail(body, detail);
          body.dataset.loaded = '1';
        } catch (err) {
          body.innerHTML = emptyState(`Could not load details: ${err.message}`);
        }
      }
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        toggle();
      }
    });
  });
}

function trendLabel(trend) {
  if (!trend || trend.slopeKgPerWeek == null) return 'insufficient data';
  const arrow = trend.slopeKgPerWeek > 0 ? '+' : '';
  return `${arrow}${trend.slopeKgPerWeek} kg/wk${trend.r2 != null ? ` (R² ${trend.r2})` : ''}`;
}

function renderExerciseDetail(el, d) {
  const chips = [
    { l: 'Sessions', v: d.sessions.length },
    { l: 'Best weight', v: `${d.bestWeightKg} kg` },
    { l: 'Best est. 1RM', v: `${d.bestE1rmKg} kg` },
    { l: 'Trend', v: trendLabel(d.trend) },
  ];
  const proj = (d.projection ?? [])
    .map((p) => `<span class="proj-chip">+${p.weeks}w <strong>${p.e1rmKg} kg</strong></span>`)
    .join('');
  const prs = (d.prs ?? []).length
    ? `<div class="subhead">PR history (latest first)</div><div class="pr-list">${d.prs
        .map(
          (p) => `<div class="pr-item">
            <span>${p.type === 'weight' ? `Weight PR: ${p.value} kg × ${p.reps}` : p.type === 'reps' ? `Rep PR: ${p.value} reps × ${p.weightKg} kg` : `Est. 1RM PR: ${p.value} kg (${p.weightKg} kg × ${p.reps})`}</span>
            <span class="recent-date">${fmtDate(p.date)}</span>
          </div>`,
        )
        .join('')}</div>`
    : '';
  const rows = d.sessions
    .slice()
    .reverse()
    .map(
      (s) => `<tr${s.isPr ? ' class="pr-row"' : ''}>
        <td>${fmtDate(s.date)}${s.isPr ? ' <span class="pr-badge">PR</span>' : ''}</td>
        <td>${s.topSet ? `${s.topSet.weightKg} kg × ${s.topSet.reps}` : '—'}</td>
        <td>${s.e1rmKg ? `${s.e1rmKg} kg` : '—'}</td>
        <td>${fmtInt(s.volumeKg)} kg</td>
        <td>${s.sets}</td>
        <td>${s.reps}</td>
        <td>${s.avgRpe ?? '—'}</td>
      </tr>`,
    )
    .join('');
  el.innerHTML = `
    <div class="pc-stats">
      ${chips.map((c) => `<div class="pc-stat"><span class="pc-label">${c.l}</span><span class="pc-value">${c.v}</span></div>`).join('')}
    </div>
    ${d.recommendation ? `<div class="pc-goal">${escapeHtml(d.recommendation)}</div>` : ''}
    ${proj ? `<div class="pc-proj">${proj}</div>` : ''}
    <div class="subhead">${(d.e1rmSeries ?? []).length >= 2 ? 'Est. 1RM per session' : 'Top-set reps per session'}</div>
    <div class="chart ex-chart"></div>
    ${prs}
    <div class="subhead">Session log</div>
    <div class="table-scroll">
      <table class="set-table">
        <thead><tr><th>Date</th><th>Top set</th><th>Est. 1RM</th><th>Volume</th><th>Sets</th><th>Reps</th><th>Avg RPE</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  const series = (d.e1rmSeries ?? []).length >= 2
    ? d.e1rmSeries.map((p) => ({ date: p.date, v: p.e1rmKg }))
    : (d.repsSeries ?? []).map((p) => ({ date: p.date, v: p.reps }));
  renderExerciseLineChart(el.querySelector('.ex-chart'), series);
}

function renderExerciseLineChart(el, series) {
  const pts = (series ?? []).slice();
  if (pts.length < 2) {
    el.innerHTML = emptyState('Not enough sessions yet to chart this exercise.');
    return;
  }
  const W = 720, H = 200, PL = 46, PR = 12, PT = 14, PB = 28;
  const iw = W - PL - PR, ih = H - PT - PB;
  const values = pts.map((p) => p.v);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = Math.max(1, (max - min) * 0.1);
  const lo = min - pad;
  const hi = max + pad;
  const sx = (i) => PL + (i / (pts.length - 1)) * iw;
  const sy = (v) => PT + ih - ((v - lo) / (hi - lo)) * ih;
  const line = pts.map((p, i) => `${sx(i).toFixed(1)},${sy(p.v).toFixed(1)}`).join(' ');
  const grid = [0, 0.5, 1]
    .map((t) => {
      const y = PT + ih - t * ih;
      return `<line x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
        <text x="${PL - 6}" y="${(y + 3).toFixed(1)}" font-size="11.5" fill="#626b7d" text-anchor="end">${(lo + t * (hi - lo)).toFixed(1)}</text>`;
    })
    .join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}">${grid}
    <polyline points="${line}" fill="none" stroke="#7c9bff" stroke-width="2"/>
    ${pts.map((p, i) => `<circle class="chart-dot" cx="${sx(i).toFixed(1)}" cy="${sy(p.v).toFixed(1)}" r="4" fill="#7c9bff"><title>${escapeHtml(p.date)}: ${p.v}</title></circle>`).join('')}
    <text x="${PL}" y="${H - 10}" font-size="10" fill="#98a1b3">${escapeHtml(pts[0].date)}</text>
    <text x="${W - PR}" y="${H - 10}" font-size="10" fill="#98a1b3" text-anchor="end">${escapeHtml(pts[pts.length - 1].date)}</text>
  </svg>`;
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
        <text x="${PL - 8}" y="${(y + 3).toFixed(1)}" font-size="11.5" fill="#626b7d" text-anchor="end">${fmtCompact(v)}</text>`;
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
        <text x="${cx}" y="${(y - 5).toFixed(1)}" font-size="10.5" fill="#98a1b3" text-anchor="middle">${fmtCompact(d.volumeKg)}</text>
        <text x="${cx}" y="${H - 16}" font-size="11" fill="#98a1b3" text-anchor="middle">${escapeHtml(d.month.slice(5))}</text>`;
    })
    .join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
    ${grid}${bars}
    <text x="14" y="${(PT + ih / 2).toFixed(1)}" font-size="11" fill="#626b7d" text-anchor="middle" transform="rotate(-90 14 ${(PT + ih / 2).toFixed(1)})">Volume (kg)</text>
    <text x="${(PL + iw / 2).toFixed(1)}" y="${H - 3}" font-size="11" fill="#626b7d" text-anchor="middle">Month</text>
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
          <span class="recent-meta">${w.stats.sets} sets · ${fmtInt(w.stats.reps)} reps · ${fmtInt(w.stats.volumeKg)} kg${w.stats.avgRpe ? ` · RPE ${w.stats.avgRpe}` : ''}</span>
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
          <span class="workout-summary">${w.stats.sets} sets · ${fmtInt(w.stats.reps)} reps · ${fmtInt(w.stats.volumeKg)} kg${w.stats.durationMin ? ` · ${fmtHours(w.stats.durationMin)}` : ''}${w.stats.avgRpe ? ` · RPE ${w.stats.avgRpe}` : ''}${w.stats.densityKgPerMin ? ` · ${w.stats.densityKgPerMin} kg/min` : ''}</span>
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
      const workingSets = (ex.sets || []).filter((s) => s.type !== 'warmup');
      let exVolume = 0;
      let exReps = 0;
      let topSet = null;
      for (const s of workingSets) {
        const weight = Number(s.weight_kg) || 0;
        const r = Number(s.reps) || 0;
        exVolume += weight * r;
        exReps += r;
        if (!topSet || weight > topSet.weight) topSet = { weight, reps: r };
      }
      const e1rm = topSet ? est1rm(topSet.weight, topSet.reps) : null;
      const chips = [
        `${fmtInt(Math.round(exVolume))} kg`,
        `${workingSets.length} sets`,
        `${exReps} reps`,
        topSet ? `top ${topSet.weight} kg × ${topSet.reps}` : null,
        e1rm ? `est. 1RM ${e1rm} kg` : null,
      ].filter(Boolean);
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
        <div class="ex-chips">${chips.map((c) => `<span class="chip">${escapeHtml(c)}</span>`).join('')}</div>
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
        <text x="${PL - 8}" y="${(y + 3).toFixed(1)}" font-size="11.5" fill="#626b7d" text-anchor="end">${(min + t * (max - min)).toFixed(1)}</text>`;
    })
    .join('');
  chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
    ${grid}
    <polyline points="${points}" fill="none" stroke="#4ade80" stroke-width="2"/>
    ${series.map((m, i) => `<circle class="chart-dot" data-tip="${escapeHtml(m.date)}: ${escapeHtml(m.weight_kg)} kg" cx="${sx(i).toFixed(1)}" cy="${sy(m.weight_kg).toFixed(1)}" r="4" fill="#4ade80"><title>${escapeHtml(m.date)}: ${escapeHtml(m.weight_kg)} kg</title></circle>`).join('')}
    <text x="${PL}" y="${H - 16}" font-size="10" fill="#98a1b3">${escapeHtml(series[0].date)}</text>
    <text x="${W - PR}" y="${H - 16}" font-size="10" fill="#98a1b3" text-anchor="end">${escapeHtml(series[series.length - 1].date)}</text>
    <text x="14" y="${(PT + ih / 2).toFixed(1)}" font-size="11" fill="#626b7d" text-anchor="middle" transform="rotate(-90 14 ${(PT + ih / 2).toFixed(1)})">Weight (kg)</text>
    <text x="${(PL + iw / 2).toFixed(1)}" y="${H - 3}" font-size="11" fill="#626b7d" text-anchor="middle">Date</text>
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
        <text x="${PL - 8}" y="${(y + 3).toFixed(1)}" font-size="11.5" fill="#626b7d" text-anchor="end">${(min + t * (max - min)).toFixed(1)}</text>`;
    })
    .join('');
  chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
    ${grid}
    <polyline points="${pts}" fill="none" stroke="#4ade80" stroke-width="2"/>
    <line x1="${lastX.toFixed(1)}" y1="${lastY.toFixed(1)}" x2="${projEndX.toFixed(1)}" y2="${projEndY.toFixed(1)}" stroke="#fbbf24" stroke-width="2" stroke-dasharray="5 4"/>
    ${series.map((s, i) => `<circle class="chart-dot" data-tip="${escapeHtml(s.date)}: ${s.weightKg} kg" cx="${sx(i).toFixed(1)}" cy="${sy(s.weightKg).toFixed(1)}" r="4" fill="#4ade80"><title>${escapeHtml(s.date)}: ${s.weightKg} kg</title></circle>`).join('')}
    <text x="${PL}" y="${H - 16}" font-size="10" fill="#98a1b3">${escapeHtml(series[0].date)}</text>
    <text x="${W - PR}" y="${H - 16}" font-size="10" fill="#fbbf24" text-anchor="end">+12w projection</text>
    <text x="14" y="${(PT + ih / 2).toFixed(1)}" font-size="11" fill="#626b7d" text-anchor="middle" transform="rotate(-90 14 ${(PT + ih / 2).toFixed(1)})">Weight (kg)</text>
    <text x="${(PL + iw / 2).toFixed(1)}" y="${H - 3}" font-size="11" fill="#626b7d" text-anchor="middle">Date</text>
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
        <text x="${PL - 8}" y="${(y + 3).toFixed(1)}" font-size="11.5" fill="#626b7d" text-anchor="end">${(min + k * (max - min)).toFixed(1)}</text>`;
    })
    .join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
    ${grid}
    <polyline points="${pts}" fill="none" stroke="#7c9bff" stroke-width="2"/>
    ${slope != null ? `<line x1="${lastX.toFixed(1)}" y1="${lastY.toFixed(1)}" x2="${projEndX.toFixed(1)}" y2="${projEndY.toFixed(1)}" stroke="#fbbf24" stroke-width="2" stroke-dasharray="5 4"/>` : ''}
    ${series.map((s, i) => `<circle class="chart-dot" cx="${sx(i).toFixed(1)}" cy="${sy(s.v).toFixed(1)}" r="4" fill="#7c9bff"><title>${escapeHtml(s.date)}: ${s.v} kg</title></circle>`).join('')}
    <text x="${PL}" y="${H - 16}" font-size="10" fill="#98a1b3">${escapeHtml(series[0].date)}</text>
    <text x="${W - PR}" y="${H - 16}" font-size="10" fill="#fbbf24" text-anchor="end">${escapeHtml(series[series.length - 1].date)} +12w</text>
    <text x="14" y="${(PT + ih / 2).toFixed(1)}" font-size="11" fill="#626b7d" text-anchor="middle" transform="rotate(-90 14 ${(PT + ih / 2).toFixed(1)})">Weight (kg)</text>
    <text x="${(PL + iw / 2).toFixed(1)}" y="${H - 3}" font-size="11" fill="#626b7d" text-anchor="middle">Date</text>
  </svg>`;
}

const ACWR_ZONES = {
  'no-data': { label: 'Not enough data', cls: '' },
  undertraining: { label: 'Undertraining', cls: 'zone-warn' },
  optimal: { label: 'Optimal range', cls: 'zone-ok' },
  'spike-risk': { label: 'Spike — injury-risk range', cls: 'zone-bad' },
};

function renderLoad(load) {
  const chipsEl = $('load-chips');
  const chartEl = $('load-weeks-chart');
  const noteEl = $('load-interpretation');
  if (!load || load.acwr == null) {
    chipsEl.innerHTML = emptyState('Log a few more workouts to compute training load.');
    chartEl.innerHTML = '';
    noteEl.textContent = '';
    return;
  }
  const zone = ACWR_ZONES[load.acwrZone] ?? ACWR_ZONES.optimal;
  const chips = [
    { l: 'Acute load (7d)', v: `${fmtInt(load.acuteLoadKg)} kg` },
    { l: 'Chronic load (4wk avg)', v: `${fmtInt(load.chronicWeeklyKg)} kg/wk` },
    { l: 'ACWR (acute:chronic workload ratio)', v: `${load.acwr} — ${zone.label}`, zone: zone.cls },
    { l: 'Monotony', v: load.monotony ?? '—', sub: 'high (>2) = same load daily' },
    { l: 'Strain', v: load.strain != null ? fmtInt(load.strain) : '—', sub: 'weekly load × monotony' },
  ];
  chipsEl.innerHTML = chips
    .map((c) => `<div class="measure-chip ${c.zone ?? ''}"><div class="m-label">${escapeHtml(c.l)}</div><div class="m-value">${escapeHtml(String(c.v))}</div>${c.sub ? `<div class="m-sub">${escapeHtml(c.sub)}</div>` : ''}</div>`)
    .join('');

  const data = load.weeklySeries ?? [];
  const W = 720, H = 220, PL = 48, PR = 12, PT = 16, PB = 30;
  const iw = W - PL - PR, ih = H - PT - PB;
  const max = Math.max(...data.map((d) => d.volumeKg), 1);
  const bw = iw / data.length;
  const bars = data
    .map((d, i) => {
      const h = Math.max(2, (d.volumeKg / max) * ih);
      const x = PL + i * bw + bw * 0.15;
      const y = PT + ih - h;
      const w = bw * 0.7;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="#fbbf24"><title>Week of ${d.weekStart}: ${fmtInt(d.volumeKg)} kg across ${d.sessions} sessions</title></rect>
        <text x="${(x + w / 2).toFixed(1)}" y="${(y - 5).toFixed(1)}" font-size="9" fill="#98a1b3" text-anchor="middle">${d.volumeKg ? fmtCompact(d.volumeKg) : ''}</text>
        <text x="${(x + w / 2).toFixed(1)}" y="${H - 12}" font-size="9" fill="#626b7d" text-anchor="middle">${d.weekStart.slice(5)}</text>`;
    })
    .join('');
  chartEl.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
    ${[0, 0.5, 1].map((t) => {
      const y = PT + ih - t * ih;
      return `<line x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/><text x="${PL - 6}" y="${(y + 3).toFixed(1)}" font-size="11.5" fill="#626b7d" text-anchor="end">${fmtCompact(max * t)}</text>`;
    }).join('')}
    ${bars}
  </svg>`;
  noteEl.textContent =
    load.acwrZone === 'optimal'
      ? `Your 7-day load is ${load.acwr}× your 4-week average — inside the 0.8–1.3 'sweet spot' associated with lower injury risk (Gabbett 2016).`
      : load.acwrZone === 'spike-risk'
        ? `Your 7-day load is ${load.acwr}× your 4-week average — above 1.3, the range where spike in load is associated with higher injury risk (Gabbett 2016). Consider a lighter week.`
        : `Your 7-day load is ${load.acwr}× your 4-week average — below 0.8 (Gabbett 2016). Fine during a deload, otherwise consider adding volume.`;
}

async function loadProgress() {
  try {
    const p = await api('/api/progress');
    renderWeightProgress(p.weight);
    renderExerciseProgress(p.exercises);
    renderLoad(p.load);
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
    loadAiPreview();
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
  renderWeekdayChart(overview.weekdays);
  renderTopExercises(overview.topExercises);
  loadRecent();
  loadRecords();
  exState.list = null;
  if (measurements) {
    renderMeasurements(measurements);
  }
  loadWorkouts();
  loadProgress();
}

function renderInline(text) {
  const codes = [];
  let out = text.replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/(^|[\s(])\*(?!\s)([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_(?!\s)([^_\n]+?)_(?!_)/g, '$1<em>$2</em>')
    .replace(/\\\*/g, '*')
    .replace(/\\_/g, '_');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
}

function isTableSeparator(line) {
  return /^[\s|:-]+$/.test(line) && line.includes('-') && line.includes('|');
}

function renderTableRow(line) {
  return line
    .replace(/^\s*\|/, '')
    .replace(/\|\s*$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function renderMarkdown(md) {
  const lines = escapeHtml(md).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let list = null;
  let paragraph = [];
  let code = null;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    out.push(`<p>${paragraph.map(renderInline).join('<br/>')}</p>`);
    paragraph = [];
  };
  const closeList = () => {
    if (!list) return;
    out.push(`</${list}>`);
    list = null;
  };
  const openList = (type) => {
    if (list === type) return;
    closeList();
    out.push(`<${type}>`);
    list = type;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const line = raw.replace(/\s+$/, '');

    if (/^\s*(```|~~~)/.test(line)) {
      if (code) {
        out.push(`<pre><code>${code.join('\n')}</code></pre>`);
        code = null;
      } else {
        flushParagraph();
        closeList();
        code = [];
      }
      continue;
    }
    if (code) {
      code.push(raw);
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      closeList();
      continue;
    }

    if (line.includes('|') && isTableSeparator((lines[i + 1] ?? '').replace(/\s+$/, ''))) {
      flushParagraph();
      closeList();
      const head = renderTableRow(line);
      out.push(`<table><thead><tr>${head.map((c) => `<th>${renderInline(c)}</th>`).join('')}</tr></thead><tbody>`);
      i += 1;
      while (i + 1 < lines.length && lines[i + 1].includes('|')) {
        i += 1;
        const cells = renderTableRow(lines[i]);
        if (!cells.some((c) => c)) break;
        out.push(`<tr>${cells.map((c) => `<td>${renderInline(c)}</td>`).join('')}</tr>`);
      }
      out.push('</tbody></table>');
      continue;
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      closeList();
      const tag = heading[1].length >= 4 ? 'h4' : 'h3';
      out.push(`<${tag}>${renderInline(heading[2])}</${tag}>`);
      continue;
    }

    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushParagraph();
      closeList();
      out.push('<hr/>');
      continue;
    }

    const quote = line.match(/^\s{0,3}&gt;\s?(.*)$/);
    if (quote) {
      flushParagraph();
      closeList();
      out.push(`<blockquote>${renderInline(quote[1])}</blockquote>`);
      continue;
    }

    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      flushParagraph();
      openList('ul');
      out.push(`<li>${renderInline(bullet[1])}</li>`);
      continue;
    }

    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (numbered) {
      flushParagraph();
      openList('ol');
      out.push(`<li>${renderInline(numbered[1])}</li>`);
      continue;
    }

    paragraph.push(line.trim());
  }

  if (code) out.push(`<pre><code>${code.join('\n')}</code></pre>`);
  flushParagraph();
  closeList();
  return out.join('');
}

const chatHistory = [];

function appendChatMsg(role, content) {
  const log = $('chat-log');
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  if (role === 'assistant') {
    const body = document.createElement('div');
    body.className = 'msg-body';
    body.innerHTML = content ? renderMarkdown(content) : '<span class="thinking">Thinking…</span>';
    el.appendChild(body);
  } else {
    el.textContent = content;
  }
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return el;
}

function summarizeArgs(args) {
  const entries = Object.entries(args ?? {});
  if (!entries.length) return '';
  return entries
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(', ');
}

function renderSources(bubble, calls, meta) {
  const parts = [];
  parts.push(calls.length ? `${calls.length} tool call${calls.length === 1 ? '' : 's'}` : 'no tool calls');
  if (meta?.promptTokensEst) parts.push(`~${fmtInt(meta.promptTokensEst)} prompt tokens`);
  if (meta?.dataSyncedAt) parts.push(`data synced ${fmtDate(meta.dataSyncedAt)}`);
  if (!parts.length) return;
  const details = document.createElement('details');
  details.className = 'msg-sources';
  const summary = document.createElement('summary');
  summary.textContent = parts.join(' · ');
  details.appendChild(summary);
  if (calls.length) {
    const list = document.createElement('ul');
    for (const call of calls) {
      const args = summarizeArgs(call.arguments);
      const li = document.createElement('li');
      li.innerHTML =
        `<code>${escapeHtml(call.name)}</code>` +
        (args ? ` <span class="src-args">${escapeHtml(args)}</span>` : '') +
        ` <span class="src-size">${(call.bytes / 1024).toFixed(1)} KB${call.truncated ? ' · truncated' : ''}</span>`;
      list.appendChild(li);
    }
    details.appendChild(list);
  }
  bubble.appendChild(details);
  $('chat-log').scrollTop = $('chat-log').scrollHeight;
}

async function loadAiPreview() {
  const el = $('ai-inspector-body');
  if (!el) return;
  try {
    const data = await api('/api/analyze/preview');
    const tools = data.tools
      .map((t) => `<li><code>${escapeHtml(t.name)}</code> <span class="src-args">${escapeHtml(t.description)}</span></li>`)
      .join('');
    const synced = data.data.stale
      ? `<p class="ai-stale">Cached data is ${data.data.ageHours == null ? 'missing' : `${fmtInt(data.data.ageHours)}h old`} — answers only cover what has been synced.</p>`
      : `<p class="fineprint">Cached data is ${fmtInt(data.data.ageHours)}h old and covers ${fmtInt(data.data.workouts)} workouts, ${fmtInt(data.data.measurements)} measurements.</p>`;
    el.innerHTML = `
      <p class="fineprint">No data dump is sent. The assistant gets ${data.toolCount} read-only tools and calls them per question; every answer lists the tools it used.</p>
      <div class="ai-contract-stats">
        <span>${data.toolCount} tools</span>
        <span>~${fmtInt(data.contractTokensEst)} contract tokens</span>
        <span>${fmtCompact(data.data.cachedBytes)} B reachable</span>
        <span>max ${data.limits.maxRounds} rounds</span>
        <span>${Math.round(data.limits.toolResultBudgetBytes / 1024)} KB tool budget</span>
      </div>
      ${synced}
      <details class="ai-contract-more"><summary>Tool list</summary><ul class="ai-tool-list">${tools}</ul></details>
      <details class="ai-contract-more"><summary>System prompt</summary><p class="ai-prompt-text">${escapeHtml(data.systemPrompt)}</p></details>`;
  } catch (err) {
    el.innerHTML = `<p class="fineprint">${escapeHtml(err.message)}</p>`;
  }
}

async function testKey() {
  const key = $('mistral-key').value.trim();
  const status = $('key-status');
  const btn = $('test-key-btn');
  if (!key) {
    status.className = 'fineprint key-bad';
    status.textContent = 'Paste your Mistral API key first.';
    return;
  }
  btn.disabled = true;
  status.className = 'fineprint';
  status.textContent = 'Checking key against the Mistral API\u2026';
  try {
    const res = await fetch('/api/analyze/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
    });
    const data = await res.json().catch(() => ({}));
    if (data.ok) {
      const sample = (data.sample ?? []).slice(0, 3).join(', ');
      status.className = 'fineprint key-ok';
      status.textContent = `Key works \u2014 ${data.models} models available${sample ? ` (${sample}\u2026)` : ''}.`;
    } else {
      status.className = 'fineprint key-bad';
      status.textContent = `Key rejected: ${data.message || `HTTP ${data.status}`}${data.hint ? ` \u2014 ${data.hint}` : ''}`;
    }
  } catch (err) {
    status.className = 'fineprint key-bad';
    status.textContent = `Key check failed: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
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
    setAiStatus(`Done · ${model}${used}`);
  } catch (err) {
    bubbleBody.textContent = `Error: ${err.message}`;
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

function initInteractiveBackground() {
  const glow = $('bg-glow');
  const grid = document.querySelector('.bg-grid');
  const finePointer = window.matchMedia?.('(pointer: fine)').matches;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const tracking = !!glow && finePointer && !reducedMotion;

  document.addEventListener(
    'pointermove',
    (e) => {
      if (tracking) {
        glow.classList.add('is-active');
        glow.style.setProperty('--gx', `${Math.round(e.clientX)}px`);
        glow.style.setProperty('--gy', `${Math.round(e.clientY)}px`);
        if (grid) {
          const nx = e.clientX / window.innerWidth - 0.5;
          const ny = e.clientY / window.innerHeight - 0.5;
          grid.style.setProperty('--gpx', `${(-nx * 18).toFixed(1)}px`);
          grid.style.setProperty('--gpy', `${(-ny * 18).toFixed(1)}px`);
        }
      }
      const card = e.target?.closest?.('.card');
      if (!card) return;
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
      card.style.setProperty('--my', `${e.clientY - rect.top}px`);
    },
    { passive: true },
  );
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
  let exSearchTimer;
  $('exercise-search').addEventListener('input', (e) => {
    clearTimeout(exSearchTimer);
    exSearchTimer = setTimeout(() => {
      exState.query = e.target.value;
      renderExerciseCards();
    }, 200);
  });
  $('exercise-sort').addEventListener('change', (e) => {
    exState.sort = e.target.value;
    renderExerciseCards();
  });
  $('analyze-btn').addEventListener('click', sendChat);
  $('test-key-btn').addEventListener('click', testKey);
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
    renderAll({
      totalWorkouts: 0, totalVolumeKg: 0, totalSets: 0, totalReps: 0, totalMinutes: 0,
      avgDurationMin: null, avgRpe: null, workoutsPerWeek: 0, consistencyPct: 0,
      longestStreakDays: 0, weekdays: [], workoutsThisMonth: 0, volumeThisMonthKg: 0,
      currentStreakDays: 0, firstWorkout: null, lastWorkout: null, monthly: [], topExercises: [],
    }, null);
    showToast('Press Sync to load your Hevy data', 'info');
  }
  loadAiPreview();
}

initInteractiveBackground();
init();
