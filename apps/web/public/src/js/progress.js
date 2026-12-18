import { $, api, deltaChip, emptyState, escapeHtml, fmtCompact, fmtNum, fmtVolume, fmtWeight, isStaleRequest, showToast, state, toDisplay, unitLabel } from './core.js';
import { renderBarChart, renderLineChart, SVG } from './charts.js';

const ACWR_ZONES = {
  undertraining: { label: 'undertraining', className: 'zone-low' },
  optimal: { label: 'optimal', className: 'zone-ok' },
  'spike-risk': { label: 'spike risk', className: 'zone-high' },
  'no-data': { label: 'no data', className: 'zone-low' },
};

export async function loadProgress() {
  try {
    const [progress, compare] = await Promise.all([api('/api/progress'), api(`/api/compare?days=${state.compareDays}`)]);
    renderLoad(progress.load);
    renderDeload(progress.deload, progress.load);
    renderDetraining(progress.detraining, progress.load);
    renderExerciseProgress(progress.exercises);
    renderProgressCompare(compare);
  } catch (err) {
    if (isStaleRequest(err)) return;
    showToast(`Could not load progress: ${err.message}`, 'error');
  }
}

function renderLoad(load) {
  const zone = ACWR_ZONES[load.acwrZone] ?? ACWR_ZONES['no-data'];
  $('load-chips').innerHTML = [
    { label: 'ACWR (7 / 28 day)', value: load.acwr == null ? '—' : `${load.acwr}`, sub: `<span class="${zone.className}">${zone.label}</span>` },
    { label: 'Acute load', value: fmtVolume(load.acuteLoadKg) },
    { label: 'Chronic weekly', value: fmtVolume(load.chronicWeeklyKg) },
    { label: 'Monotony', value: load.monotony ?? '—' },
    { label: 'Strain', value: load.strain == null ? '—' : fmtCompact(load.strain) },
    { label: 'vs 4-week baseline', value: load.weekOverBaselinePct == null ? '—' : `${load.weekOverBaselinePct > 0 ? '+' : ''}${load.weekOverBaselinePct}%` },
  ]
    .map(
      (chip) => `<div class="measure-chip"><div class="m-label">${chip.label}</div><div class="m-value">${chip.value}</div><div class="fineprint">${chip.sub ?? ''}</div></div>`,
    )
    .join('');
  renderBarChart(
    $('load-weeks-chart'),
    load.weeklySeries.map((week) => ({ label: week.weekStart.slice(5), value: week.volumeKg })),
    { format: (value) => fmtCompact(toDisplay(value)), color: SVG.amber },
  );
  $('load-interpretation').textContent =
    'ACWR compares the last 7 days with the 28-day average (Gabbett 2016); 0.8–1.3 is the low-risk band. Monotony and strain follow Foster (2001).';
}

function renderDeload(deload, load) {
  const badge = $('deload-badge');
  badge.textContent = deload.needed ? 'deload advised' : 'no deload needed';
  badge.className = `badge ${deload.needed ? 'quality-D' : 'quality-A'}`;
  $('deload').innerHTML = deload.needed
    ? `<ul class="rationale">${deload.reasons.map((reason) => `<li>${escapeHtml(reason.detail)}</li>`).join('')}</ul>
       <p class="fineprint">${escapeHtml(deload.prescription?.note ?? '')}</p>
       <div class="measurements measure-grid">
         <div class="measure-chip"><div class="m-label">Volume cut</div><div class="m-value">${deload.prescription?.volumeCutPct}%</div></div>
         <div class="measure-chip"><div class="m-label">Length</div><div class="m-value">${deload.prescription?.days} days</div></div>
         <div class="measure-chip"><div class="m-label">Intensity</div><div class="m-value">${deload.prescription?.intensityPct}%</div></div>
       </div>`
    : `<p class="fineprint">Load ratios${load.acwr == null ? '' : ` (ACWR ${load.acwr})`} and stall counts are within range — keep pushing.</p>`;
}

function renderDetraining(detraining, load) {
  $('detraining-age').textContent = detraining.lastWorkout ? `last session ${detraining.lastWorkout}` : '';
  $('detraining').innerHTML = `
    <div class="measurements measure-grid">
      <div class="measure-chip"><div class="m-label">Days since last session</div><div class="m-value">${detraining.daysSinceLast ?? '—'}</div></div>
      <div class="measure-chip"><div class="m-label">Longest break</div><div class="m-value">${detraining.longestBreakDays} days</div></div>
      <div class="measure-chip"><div class="m-label">Breaks (14d+)</div><div class="m-value">${detraining.breaks.length}</div></div>
      <div class="measure-chip"><div class="m-label">Last week</div><div class="m-value">${fmtVolume(load.lastWeekKg)}</div></div>
    </div>
    ${
      detraining.returning
        ? `<p class="fineprint warn">${escapeHtml(detraining.rampSuggestion?.note ?? '')} Suggested ramp: ${detraining.rampSuggestion?.week1Pct}% → ${detraining.rampSuggestion?.week2Pct}% → ${detraining.rampSuggestion?.week3Pct}% of previous volume.</p>`
        : ''
    }
    ${
      detraining.breaks.length
        ? `<ul class="plain-list">${detraining.breaks
            .slice(0, 4)
            .map((gap) => `<li><span>${gap.after} → ${gap.resumed}</span><span>${gap.days} days</span></li>`)
            .join('')}</ul>`
        : ''
    }`;
}

function renderExerciseProgress(list) {
  const el = $('exercise-progress');
  if (!list?.length) {
    el.innerHTML = emptyState('No exercise data yet — sync to load progress.');
    return;
  }
  el.innerHTML = list
    .map((exercise, index) => {
      const slope = exercise.slopeKgPerWeek;
      const milestone = exercise.weeksToNext5kg != null ? `~${exercise.weeksToNext5kg}w to +${fmtWeight(5)}` : '';
      const projection = (exercise.projection ?? [])
        .map((point) => `<div class="measure-chip"><div class="m-label">+${point.weeks}w</div><div class="m-value">${fmtWeight(point.e1rmKg)}</div></div>`)
        .join('');
      return `<div class="progress-card" data-idx="${index}">
        <div class="progress-card-head" role="button" tabindex="0" aria-label="Toggle exercise progress chart" aria-expanded="false">
          <div class="ex-card-title"><span class="ex-name">${escapeHtml(exercise.title)}</span>
            ${slope != null && slope <= 0 ? '<span class="plateau-flag">flat</span>' : ''}
          </div>
          <div class="ex-card-meta">
            <span>${fmtWeight(exercise.currentE1rmKg)} now</span>
            <span>best ${fmtWeight(exercise.bestE1rmKg)}</span>
            <span>${slope == null ? 'insufficient data' : `${slope > 0 ? '+' : ''}${fmtWeight(slope, 2)}/wk`}</span>
            <span>${milestone}</span>
          </div>
          <span class="chevron">›</span>
        </div>
        <div class="progress-card-body hidden">
          <div class="chart ex-chart"></div>
          <div class="measurements measure-grid">${projection}</div>
        </div>
      </div>`;
    })
    .join('');
  el.querySelectorAll('.progress-card').forEach((card) => {
    const head = card.querySelector('.progress-card-head');
    const body = card.querySelector('.progress-card-body');
    const toggle = () => {
      const isHidden = body.classList.contains('hidden');
      body.classList.toggle('hidden', !isHidden);
      card.classList.toggle('open', isHidden);
      head.setAttribute('aria-expanded', String(isHidden));
      if (isHidden && !body.dataset.loaded) {
        const exercise = list[Number(card.dataset.idx)];
        renderLineChart(
          body.querySelector('.ex-chart'),
          exercise.series.map((point) => ({ date: point.date, value: point.e1rmKg })),
          {
            yLabel: `Est. 1RM (${unitLabel()})`,
            format: (value) => fmtNum(toDisplay(value), 0),
          },
        );
        body.dataset.loaded = '1';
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

export function renderProgressCompare(compare) {
  const el = $('progress-compare');
  if (!compare) {
    el.innerHTML = emptyState('No comparison available.');
    return;
  }
  el.innerHTML = `
    <div class="measurements measure-grid">
      ${deltaChip('Sessions', compare.deltas.sessions, (value) => `${value}`)}
      ${deltaChip('Volume', compare.deltas.volumeKg, (value) => fmtVolume(value))}
      ${deltaChip('Effective sets', compare.deltas.effectiveSets, (value) => fmtNum(value))}
      ${deltaChip('Minutes', compare.deltas.minutes, (value) => fmtNum(value, 0))}
      ${deltaChip('Avg RPE', compare.deltas.avgRpe, (value) => fmtNum(value))}
    </div>
    <div class="table-scroll"><table class="set-table"><thead><tr><th>Lift</th><th>Now</th><th>Before</th><th>Change</th></tr></thead><tbody>
      ${(compare.liftShift ?? [])
        .slice(0, 8)
        .map(
          (lift) => `<tr><td>${escapeHtml(lift.title)}</td><td>${fmtWeight(lift.currentE1rmKg)}</td><td>${fmtWeight(lift.previousE1rmKg)}</td>
            <td class="${lift.changeKg > 0 ? 'delta-up' : lift.changeKg < 0 ? 'delta-down' : ''}">${lift.changeKg > 0 ? '+' : ''}${fmtWeight(lift.changeKg)}</td></tr>`,
        )
        .join('')}
    </tbody></table></div>`;
}
