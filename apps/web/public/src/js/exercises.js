import { $, api, emptyState, escapeHtml, fmtDate, fmtInt, fmtNum, fmtVolume, fmtWeight, formatRecord, isStaleRequest, state, unitLabel, toDisplay } from './core.js';
import { renderLineChart, SVG } from './charts.js';

export async function loadExerciseBrowser() {
  const el = $('exercise-browser');
  if (!el) return;
  if (state.exList) {
    renderExerciseCards();
    return;
  }
  el.innerHTML = '<div class="skeleton sk-200"></div>';
  try {
    const data = await api('/api/exercises');
    state.exList = data.exercises ?? [];
    state.exTaxonomy = data.taxonomy;
    const filter = $('exercise-muscle');
    if (filter) filter.dataset.filled = '';
    populateMuscleFilter(state.exList);
    const options = $('exercise-options');
    if (options) options.innerHTML = state.exList.map((exercise) => `<option value="${escapeHtml(exercise.title)}"></option>`).join('');
    renderExerciseCards();
  } catch (err) {
    if (isStaleRequest(err)) return;
    el.innerHTML = emptyState(`Could not load exercises: ${err.message}`);
  }
}

function populateMuscleFilter(list) {
  const select = $('exercise-muscle');
  if (!select || select.dataset.filled) return;
  const muscles = [...new Set(list.map((entry) => entry.primaryMuscle).filter(Boolean))].sort();
  select.innerHTML = `<option value="">All muscles</option>${muscles
    .map((muscle) => `<option value="${escapeHtml(muscle)}">${escapeHtml(muscle.replace(/_/g, ' '))}</option>`)
    .join('')}`;
  select.dataset.filled = '1';
}

function sortExercises(list) {
  const sorted = [...list];
  switch (state.exSort) {
    case 'sessions':
      sorted.sort((a, b) => b.sessions - a.sessions);
      break;
    case 'bestWeight':
      sorted.sort((a, b) => (b.bestWeightKg || 0) - (a.bestWeightKg || 0));
      break;
    case 'bestE1rm':
      sorted.sort((a, b) => (b.bestE1rmKg || 0) - (a.bestE1rmKg || 0));
      break;
    case 'recent':
      sorted.sort((a, b) => String(b.lastDone || '').localeCompare(String(a.lastDone || '')));
      break;
    case 'trend':
      sorted.sort((a, b) => (b.trendSlopeKgPerWeek ?? -99) - (a.trendSlopeKgPerWeek ?? -99));
      break;
    case 'stalled':
      sorted.sort((a, b) => Number(b.stalled) - Number(a.stalled) || b.volumeKg - a.volumeKg);
      break;
    default:
      sorted.sort((a, b) => b.volumeKg - a.volumeKg);
  }
  return sorted;
}

export function renderExerciseCards() {
  const el = $('exercise-browser');
  if (!el) return;
  const query = state.exQuery.toLowerCase();
  const list = sortExercises(state.exList ?? []).filter(
    (exercise) =>
      (!query || (exercise.title || '').toLowerCase().includes(query)) &&
      (!state.exMuscle || exercise.primaryMuscle === state.exMuscle),
  );
  if (!list.length) {
    el.innerHTML = emptyState(state.exQuery ? `No exercises match “${state.exQuery}”.` : 'No exercises yet — sync to load your history.');
    return;
  }
  const visible = list.slice(0, state.exLimit);
  el.innerHTML = visible
    .map(
      (exercise) => `<div class="ex-card" data-key="${escapeHtml(exercise.key)}" data-open="0">
        <div class="ex-card-head" role="button" tabindex="0" aria-label="Expand exercise details" aria-expanded="false">
          <div class="ex-card-title">
            <span class="ex-name">${escapeHtml(exercise.title)}</span>
            <span class="muscle-chip">${escapeHtml((exercise.primaryMuscle || 'other').replace(/_/g, ' '))}</span>
            ${exercise.plateaued ? '<span class="plateau-flag" title="No meaningful est. 1RM progress recently">plateau</span>' : ''}
            ${exercise.progression?.status === 'deload' ? '<span class="deload-flag">deload due</span>' : ''}
          </div>
          <div class="ex-card-meta">
            <span>${exercise.sessions} sessions · ${exercise.frequencyPerWeek}/wk (6 mo)</span>
            <span>${fmtInt(exercise.sets)} sets · ${fmtNum(exercise.effectiveSets)} effective</span>
            <span>${fmtVolume(exercise.volumeKg)} total</span>
            <span>best ${fmtWeight(exercise.bestWeightKg)}</span>
            <span>est. 1RM ${fmtWeight(exercise.bestE1rmKg)}</span>
            <span>last ${fmtDate(exercise.lastDone)}</span>
          </div>
          <span class="chevron">›</span>
        </div>
        <div class="ex-card-body hidden"><div class="skeleton sk-120"></div></div>
      </div>`,
    )
    .join('') + (list.length > visible.length
      ? `<div class="fineprint">Showing ${visible.length} of ${list.length} exercises <button type="button" class="btn btn-ghost btn-small" data-exercise-more>Show more</button></div>`
      : '');
  el.querySelector('[data-exercise-more]')?.addEventListener('click', () => {
    state.exLimit += 60;
    renderExerciseCards();
  });
  el.querySelectorAll('.ex-card-head').forEach((head) => {
    const toggle = async () => {
      const card = head.parentElement;
      const body = card.querySelector('.ex-card-body');
      if (card.dataset.open === '1') {
        card.dataset.open = '0';
        head.setAttribute('aria-expanded', 'false');
        body.classList.add('hidden');
        return;
      }
      card.dataset.open = '1';
      head.setAttribute('aria-expanded', 'true');
      body.classList.remove('hidden');
      if (!body.dataset.loaded) {
        try {
          const detail = await api(`/api/exercises/detail?key=${encodeURIComponent(card.dataset.key)}`);
          renderExerciseDetail(body, detail);
          body.dataset.loaded = '1';
        } catch (err) {
          if (isStaleRequest(err)) return;
          body.innerHTML = emptyState(`Could not load details: ${err.message}`);
        }
      }
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggle();
      }
    });
  });
}

function trendLabel(trend) {
  if (!trend || trend.slopeKgPerWeek == null) return 'insufficient data';
  const arrow = trend.slopeKgPerWeek > 0 ? '+' : '';
  return `${arrow}${fmtWeight(trend.slopeKgPerWeek, 2)}/wk${trend.r2 != null ? ` (R² ${trend.r2})` : ''}`;
}

export function renderExerciseDetail(el, detail) {
  const chips = [
    { label: 'Sessions', value: detail.totalSessions ?? detail.sessions.length },
    { label: 'Best weight', value: fmtWeight(detail.bestWeightKg) },
    { label: 'Best est. 1RM', value: fmtWeight(detail.bestE1rmKg) },
    { label: 'Best session', value: fmtVolume(detail.bestVolumeKg ?? 0) },
    { label: 'Trend', value: trendLabel(detail.trend) },
    { label: 'Status', value: String(detail.progression?.status ?? '—').replace(/_/g, ' ') },
    {
      label: 'Target',
      value:
        detail.progression?.targetWeightKg != null
          ? `${fmtWeight(detail.progression.targetWeightKg)} × ${detail.progression.targetReps}`
          : '—',
    },
    { label: 'Muscles', value: [detail.muscles?.primary, ...(detail.muscles?.secondary ?? [])].filter(Boolean).join(', '), wide: true },
  ];
  const projection = (detail.projection ?? [])
    .map((point) => `<div class="measure-chip"><div class="m-label">+${point.weeks}w est. 1RM</div><div class="m-value">${fmtWeight(point.e1rmKg)}</div></div>`)
    .join('');
  const prs = (detail.prs ?? [])
    .slice(0, 6)
    .map((pr) => `<li><span>${formatRecord(pr)}</span><span class="fineprint">${pr.date}</span></li>`)
    .join('');
  const ramp = Array.isArray(detail.warmup) ? detail.warmup : (detail.warmup?.ramp ?? []);
  const warmup = ramp
    .map((step) => `<span class="warmup-chip">${fmtWeight(step.weightKg)} × ${step.reps} <span class="fineprint">${step.pct}%</span></span>`)
    .join('');
  const sessions = (detail.sessions ?? [])
    .slice(-8)
    .reverse()
    .map(
      (session) => `<tr>
        <td>${session.date}</td>
        <td>${session.topSet ? `${fmtWeight(session.topSet.weightKg)} × ${session.topSet.reps}` : `${session.topReps} reps`}</td>
        <td>${fmtVolume(session.volumeKg)}</td>
        <td>${fmtNum(session.effectiveSets)}</td>
        <td>${session.avgRpe ?? '—'}</td>
        <td>${session.e1rmKg ? fmtWeight(session.e1rmKg) : '—'}</td>
        <td>${session.isPr ? '<span class="pr-flag">PR</span>' : ''}</td>
      </tr>`,
    )
    .join('');

  el.innerHTML = `
    <div class="measurements measure-grid">${chips
      .map(
        (chip) =>
          `<div class="measure-chip${chip.wide ? ' wide' : ''}"><div class="m-label">${escapeHtml(chip.label)}</div><div class="m-value">${escapeHtml(String(chip.value ?? '—'))}</div></div>`,
      )
      .join('')}</div>
    <p class="fineprint recommendation">${escapeHtml(detail.recommendation ?? '')}</p>
    ${warmup ? `<div class="warmup-row"><span class="fineprint">Warm-up ramp:</span> ${warmup}</div>` : ''}
    <div class="grid-2">
      <div><h3>Est. 1RM history</h3><div class="chart ex-chart"></div></div>
      <div><h3>Projection</h3><div class="measurements measure-grid">${projection || '<p class="fineprint">Log more sessions to project.</p>'}</div>
        ${detail.e1rmBand ? `<p class="fineprint">Latest estimate ${fmtWeight(detail.e1rmBand.kg)} (${fmtWeight(detail.e1rmBand.lowKg)}–${fmtWeight(detail.e1rmBand.highKg)}, RPE-adjusted).</p>` : ''}
        <h3>PRs</h3><ul class="plain-list">${prs || '<li class="fineprint">No PRs yet.</li>'}</ul></div>
    </div>
    <h3>Recent sessions</h3>
    <div class="table-scroll"><table class="set-table"><thead><tr><th>Date</th><th>Top set</th><th>Volume</th><th>Eff. sets</th><th>RPE</th><th>Est. 1RM</th><th></th></tr></thead><tbody>${sessions}</tbody></table></div>`;

  renderLineChart(el.querySelector('.ex-chart'), (detail.e1rmSeries ?? []).map((point) => ({ date: point.date, value: point.e1rmKg })), {
    yLabel: `Est. 1RM (${unitLabel()})`,
    format: (value) => fmtNum(toDisplay(value), 0),
    color: SVG.accent,
  });
}
