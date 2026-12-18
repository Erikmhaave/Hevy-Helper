import { $, api, convertDisplay, deltaChip, emptyOverview, escapeHtml, fmtDate, fmtDateTime, fmtHours, fmtInt, fmtNum, fmtVolume, fmtWeight, formatRecord, fromDisplay, isAllowedProfileImage, isStaleRequest, showToast, state, toDisplay, unitLabel } from './core.js';
import { volumeChart, weekdayStrip, renderBarChart, SVG } from './charts.js';

function applyBootstrap(data) {
  if (data.me) {
    $('username').textContent = data.me.username || 'Hevy user';
    if (data.me.profilePic && isAllowedProfileImage(data.me.profilePic)) {
      $('avatar').src = data.me.profilePic;
      $('avatar').classList.remove('hidden');
      $('avatar-fallback').classList.add('hidden');
    }
  }
  setSyncStatus(data.syncStatus, data.syncError);
  renderStats(data.overview);
  renderCompare(data.compare);
  volumeChart($('volume-chart'), data.overview.monthly);
  renderBarChart(
    $('weeks-chart'),
    (data.overview.last12Weeks ?? []).map((week) => ({ label: week.weekStart.slice(5), value: week.sessions })),
    {
      format: (value) => `${Math.round(value)} sessions`,
      axisFormat: (value) => String(Math.round(value)),
      color: SVG.green,
      label: 'Sessions per week',
    },
  );
  weekdayStrip($('weekday-strip'), data.overview.weekdays);
  loadQuality();
  loadGoals();
  loadRecent();
  loadRecords();
}

export async function loadHome() {
  try {
    const data = await api('/api/bootstrap?auto=1');
    if (!data.ready) {
      renderStats(emptyOverview());
      showToast(data.syncError ? `Sync failed: ${data.syncError}` : 'Press Sync to load your Hevy data', 'info');
      return;
    }
    applyBootstrap(data);
  } catch (err) {
    if (isStaleRequest(err)) return;
    showToast(`Could not load dashboard: ${err.message}`, 'error');
  }
}

async function loadQuality() {
  try {
    renderQuality(await api('/api/quality'));
  } catch (err) {
    if (isStaleRequest(err)) return;
    $('quality-card').innerHTML = '<p class="empty">Could not load data-quality checks.</p>';
  }
}

async function loadGoals() {
  try {
    renderGoals(await api('/api/goals'));
  } catch (err) {
    if (isStaleRequest(err)) return;
    $('goals-card').innerHTML = '<p class="empty">Could not load goals.</p>';
  }
}

export function setSyncStatus(syncStatus, syncError) {
  const el = $('sync-status');
  const panel = $('sync-warnings');
  if (!el) return;
  const rawWarnings = syncStatus?.syncWarnings?.length ? syncStatus.syncWarnings : (syncStatus?.scopeWarnings ?? []);
  const warnings = (syncError ? [{ path: 'Sync', message: syncError }] : rawWarnings).map((warning) =>
    typeof warning === 'string' ? { path: 'Sync', message: warning } : warning,
  );
  const partial = syncStatus?.syncStatus === 'partial' || warnings.length > 0;
  const stale = syncStatus?.staleHours != null && syncStatus.staleHours > 24;
  if (syncError) {
    el.textContent = `Sync issue: ${syncError}`;
  } else if (!syncStatus?.syncedAt) {
    el.textContent = 'Not synced yet';
  } else {
    el.textContent = `${partial ? 'Partial sync' : 'Synced'} ${fmtDateTime(syncStatus.syncedAt)} · ${fmtInt(syncStatus.workouts)} workouts${stale ? ' · stale' : ''}${partial ? ` · ${warnings.length} warning${warnings.length === 1 ? '' : 's'}` : ''}`;
  }
  el.className = `sync-status${partial || stale ? ' warn' : ''}`;
  const title = warnings.map((warning) => `${warning.path ?? 'Sync'}: ${warning.message ?? 'Unknown warning'}`).join('\n');
  if (title) el.title = title;
  else el.removeAttribute('title');
  if (!panel) return;
  panel.classList.toggle('hidden', !warnings.length && !stale);
  if (!warnings.length && !stale) {
    panel.innerHTML = '';
    return;
  }
  panel.innerHTML = `<strong>${syncError ? 'Sync failed' : partial ? 'Some data may be incomplete' : 'Cached data is stale'}.</strong>
    ${stale ? '<p>Refresh the cache to make sure analyses use recent workouts and measurements.</p>' : ''}
    <ul>${warnings.map((warning) => `<li><code>${escapeHtml(warning.path ?? 'Sync')}</code>: ${escapeHtml(warning.message ?? 'Unknown warning')}${warning.scope ? ` <span class="fineprint">(${escapeHtml(warning.scope)})</span>` : ''}</li>`).join('')}</ul>
    ${partial && syncStatus?.lastCompleteSyncAt ? `<p class="fineprint">Last complete sync: ${escapeHtml(fmtDateTime(syncStatus.lastCompleteSyncAt))}. Analyses may not include the affected data.</p>` : ''}`;
}

export function renderStats(overview) {
  const since = overview.firstWorkout ? `since ${fmtDate(overview.firstWorkout)}` : '';
  const stats = [
    { label: 'Workouts', value: fmtInt(overview.totalWorkouts), sub: since },
    { label: 'Total volume', value: fmtVolume(overview.totalVolumeKg), sub: `${fmtInt(overview.totalSets)} sets · ${fmtNum(overview.effectiveSets)} effective` },
    { label: 'This month', value: overview.workoutsThisMonth, sub: `${fmtVolume(overview.volumeThisMonthKg)} volume` },
    {
      label: 'Week streak',
      value: `${overview.currentWeekStreak} wk`,
      sub: `longest ${overview.longestWeekStreak} wk · ${overview.consistencyPct}% consistency`,
    },
    { label: 'Total time', value: fmtHours(overview.totalMinutes), sub: `avg ${fmtHours(overview.avgDurationMin)} / session` },
    { label: 'Frequency (6 mo)', value: `${overview.workoutsPerWeek}/wk`, sub: `${overview.cardioMinutes ?? 0} cardio minutes` },
    { label: 'Avg RPE', value: overview.avgRpe ?? '—', sub: `${fmtInt(overview.warmupSets)} warm-up sets excluded` },
    {
      label: 'Body weight',
      value: overview.bodyweight ? fmtWeight(overview.bodyweight.latestKg) : '—',
      sub: overview.bodyweight ? `${overview.bodyweight.samples} entries · ${fmtDate(overview.bodyweight.latestDate)}` : 'log weight in Hevy',
    },
  ];
  $('stat-grid').innerHTML = stats
    .map((stat) => `<div class="stat"><div class="label">${stat.label}</div><div class="value">${stat.value}</div><div class="sub">${stat.sub}</div></div>`)
    .join('');
}

function renderCompare(compare) {
  if (!compare) return;
  $('compare-window').textContent = `${compare.current.startDay} → ${compare.current.endDay} vs ${compare.previous.startDay} → ${compare.previous.endDay}`;
  $('compare-deltas').innerHTML = [
    deltaChip('Sessions', compare.deltas.sessions, (value) => `${value}`),
    deltaChip('Volume', compare.deltas.volumeKg, (value) => fmtVolume(value)),
    deltaChip('Effective sets', compare.deltas.effectiveSets, (value) => fmtNum(value)),
    deltaChip('Minutes', compare.deltas.minutes, (value) => fmtNum(value, 0)),
    deltaChip('Avg RPE', compare.deltas.avgRpe, (value) => fmtNum(value)),
  ].join('');

  const lifts = (compare.liftShift ?? []).slice(0, 4);
  const muscles = (compare.muscleShift ?? []).slice(0, 3);
  $('compare-detail').innerHTML = [
    lifts.length
      ? `<div class="compare-block"><h3>Lift shift</h3><ul class="plain-list">${lifts
          .map(
            (lift) =>
              `<li><span>${escapeHtml(lift.title)}</span><span class="${lift.changeKg > 0 ? 'delta-up' : lift.changeKg < 0 ? 'delta-down' : ''}">${lift.changeKg > 0 ? '+' : ''}${fmtWeight(lift.changeKg, 2)} → ${fmtWeight(lift.currentE1rmKg)}</span></li>`,
          )
          .join('')}</ul></div>`
      : '',
    muscles.length
      ? `<div class="compare-block"><h3>Muscle shift</h3><ul class="plain-list">${muscles
          .map(
            (muscle) =>
              `<li><span>${escapeHtml(muscle.muscle.replace(/_/g, ' '))}</span><span class="${muscle.change > 0 ? 'delta-up' : muscle.change < 0 ? 'delta-down' : ''}">${muscle.change > 0 ? '+' : ''}${fmtNum(muscle.change)} sets/wk</span></li>`,
          )
          .join('')}</ul></div>`
      : '',
    compare.weightTrend
      ? `<div class="compare-block"><h3>Body weight</h3><p class="fineprint">${compare.weightTrend.kgPerWeek > 0 ? '+' : ''}${fmtWeight(compare.weightTrend.kgPerWeek, 2)}/week over ${compare.weightTrend.samples} entries</p></div>`
      : '',
  ].join('');
}

export function renderQuality(quality) {
  if (!quality) return;
  const badge = $('quality-badge');
  if (badge) {
    badge.textContent = quality.grade ? `${quality.grade} · ${quality.score}/100` : `${quality.score}/100`;
    badge.className = `badge quality-${quality.grade ?? 'C'}`;
  }
  const card = $('quality-card');
  if (!card) return;
  if (quality.issues?.length) {
    card.innerHTML = `<ul class="rationale">${quality.issues
      .slice(0, 4)
      .map(
        (issue) =>
          `<li><span class="issue-${issue.code}">${escapeHtml(issue.label ?? issue.id)}:</span> ${escapeHtml(issue.detail ?? '')} <span class="fineprint">${escapeHtml(issue.fix ?? '')}</span></li>`,
      )
      .join('')}</ul>`;
  } else {
    card.innerHTML = '<p class="fineprint">All checks pass — your data is complete enough for every analysis on this page.</p>';
  }
}

export function renderGoals(goals) {
  state.goals = goals;
  const card = $('goals-card');
  if (!card) return;
  if (!goals || !goals.hasGoals) {
    card.innerHTML =
      '<p class="fineprint">No goals set. Add a body-weight target or a lift target and every projection here (and the AI coach) will be framed against it.</p>';
    return;
  }
  const chips = [];
  if (goals.bodyweight) {
    chips.push(
      `<div class="measure-chip"><div class="m-label">Body weight → ${fmtWeight(goals.bodyweight.targetKg)}</div><div class="m-value">${fmtWeight(goals.bodyweight.currentKg)} <span class="status-${goals.bodyweight.status}">${goals.bodyweight.status}</span></div></div>`,
    );
  }
  if (goals.bodyFat) {
    chips.push(
      `<div class="measure-chip"><div class="m-label">Body fat → ${goals.bodyFat.targetPercent}%</div><div class="m-value">${goals.bodyFat.currentPercent}% <span class="status-${goals.bodyFat.status}">${goals.bodyFat.status}</span></div></div>`,
    );
  }
  for (const lift of (goals.lifts ?? []).slice(0, 4)) {
    chips.push(
      `<div class="measure-chip"><div class="m-label">${escapeHtml(lift.exercise)} → ${fmtWeight(lift.targetKg)}</div><div class="m-value">${lift.currentE1rmKg == null ? '—' : fmtWeight(lift.currentE1rmKg)} <span class="status-${lift.status}">${escapeHtml(String(lift.status).replace('_', ' '))}</span></div></div>`,
    );
  }
  chips.push(
    `<div class="measure-chip"><div class="m-label">Sessions / week</div><div class="m-value">${goals.weeklyTarget.current} / ${goals.weeklyTarget.target}</div></div>`,
  );
  card.innerHTML = chips.join('');
}

export function goalFormPayload() {
  return {
    heightCm: $('goal-height').value ? Number($('goal-height').value) : null,
    bodyweightGoalKg: $('goal-bodyweight').value ? fromDisplay(Number($('goal-bodyweight').value)) : null,
    bodyFatGoalPct: $('goal-bodyfat').value ? Number($('goal-bodyfat').value) : null,
    targetDate: $('goal-date').value || null,
    weeklySessionTarget: $('goal-sessions').value ? Number($('goal-sessions').value) : 3,
    deloadEveryWeeks: $('goal-deload').value ? Number($('goal-deload').value) : 6,
    liftGoals: state.goals?.goals?.liftGoals ?? [],
  };
}

export function updateGoalUnitLabels() {
  const unit = unitLabel();
  $('goal-bodyweight-unit').textContent = unit;
  const bodyweight = $('goal-bodyweight');
  bodyweight.min = String(toDisplay(30));
  bodyweight.max = String(toDisplay(250));
  bodyweight.step = state.unit === 'lb' ? '0.2' : '0.1';
  const lift = $('lift-goal-target');
  lift.min = String(toDisplay(1));
  lift.max = String(toDisplay(500));
  lift.step = state.unit === 'lb' ? '1' : '0.5';
  lift.placeholder = unit;
}

export function handleGoalUnitChange(previousUnit) {
  updateGoalUnitLabels();
  const form = $('goals-form');
  if (form.classList.contains('hidden') || !previousUnit || previousUnit === state.unit) return;
  for (const id of ['goal-bodyweight', 'lift-goal-target']) {
    const input = $(id);
    if (input.value === '' || !Number.isFinite(Number(input.value))) continue;
    const converted = convertDisplay(Number(input.value), previousUnit, state.unit);
    input.value = String(Math.round(converted * 100) / 100);
  }
  renderLiftGoalRows(state.goals?.goals?.liftGoals ?? []);
}

export function fillGoalForm(goals) {
  updateGoalUnitLabels();
  if (!goals) return;
  const values = goals.goals ?? {};
  $('goal-height').value = values.heightCm ?? '';
  $('goal-bodyweight').value = values.bodyweightGoalKg == null ? '' : String(Math.round(toDisplay(values.bodyweightGoalKg) * 100) / 100);
  $('goal-bodyfat').value = values.bodyFatGoalPct ?? '';
  $('goal-date').value = values.targetDate ?? '';
  $('goal-sessions').value = values.weeklySessionTarget ?? 3;
  $('goal-deload').value = values.deloadEveryWeeks ?? 6;
  renderLiftGoalRows(values.liftGoals ?? []);
}

export function renderLiftGoalRows(rows) {
  const container = $('lift-goals');
  if (!container) return;
  container.innerHTML = rows
    .map(
      (row, index) => `<div class="lift-goal-row" data-index="${index}">
        <span>${escapeHtml(row.exercise)}</span>
        <span>${fmtWeight(row.targetKg)}${row.targetDate ? ` by ${escapeHtml(row.targetDate)}` : ''}</span>
        <button class="btn btn-ghost btn-small" type="button" data-remove="${index}">Remove</button>
      </div>`,
    )
    .join('');
  container.querySelectorAll('[data-remove]').forEach((button) =>
    button.addEventListener('click', () => {
      const index = Number(button.dataset.remove);
      const next = [...(state.goals?.goals?.liftGoals ?? [])];
      next.splice(index, 1);
      if (state.goals?.goals) state.goals.goals.liftGoals = next;
      renderLiftGoalRows(next);
    }),
  );
}

async function loadRecent() {
  const el = $('recent-workouts');
  if (!el) return;
  try {
    const data = await api('/api/workouts?page=1&pageSize=5');
    if (!data.workouts.length) {
      el.innerHTML = '<p class="empty">No workouts yet.</p>';
      return;
    }
    el.innerHTML = data.workouts
      .map(
        (workout) => `<div class="recent-item">
          <div class="recent-main"><span class="recent-title">${escapeHtml(workout.title || 'Workout')}</span>
          <span class="recent-meta">${workout.stats.sets} sets · ${fmtVolume(workout.stats.volumeKg)}${workout.stats.avgRpe ? ` · RPE ${workout.stats.avgRpe}` : ''}</span></div>
          <span class="recent-date">${fmtDate(workout.start_time)}</span>
        </div>`,
      )
      .join('');
  } catch (err) {
    if (isStaleRequest(err)) return;
    el.innerHTML = '<p class="empty">Sync your data to see recent workouts.</p>';
  }
}

export async function loadRecords() {
  const home = $('records-list');
  try {
    const data = await api(`/api/records?days=${state.recordsDays}`);
    const recordsPage = state.currentPage === 'records';
    if (home) {
      const items = (data.recent ?? []).slice(0, 6);
      home.innerHTML = items.length
        ? items
            .map(
              (record) => `<div class="recent-item"><div class="recent-main"><span class="recent-title">${escapeHtml(record.exercise)}</span>
                <span class="recent-meta">${formatRecord(record)}</span></div><span class="recent-date">${fmtDate(record.date)}</span></div>`,
            )
            .join('')
        : '<p class="empty">No PRs in this window.</p>';
    }
    const table = $('records-table');
    if (table && recordsPage) {
      const head = `<div class="balance-row records-row records-head" aria-hidden="true">
        <span class="balance-muscle">Exercise</span>
        <span class="balance-value">Best</span>
        <span class="balance-value">Reps</span>
        <span class="balance-value">e1RM</span>
        <span class="balance-value">Volume</span>
        <span class="balance-since">Sessions</span>
      </div>`;
      table.innerHTML = head + (data.allTime ?? [])
        .map(
          (record) => `<div class="balance-row records-row">
            <span class="balance-muscle">${escapeHtml(record.exercise)} <span class="fineprint">${escapeHtml((record.muscles?.primary ?? '').replace(/_/g, ' '))}</span></span>
            <span class="balance-value">${fmtWeight(record.bestWeightKg)}</span>
            <span class="balance-value">${record.bestReps == null ? '—' : `${fmtInt(record.bestReps)} reps`}</span>
            <span class="balance-value">${fmtWeight(record.bestE1rmKg)}</span>
            <span class="balance-value">${fmtVolume(record.bestVolumeKg)}</span>
            <span class="balance-since">${record.sessions}× · ${fmtDate(record.lastDone)}</span>
          </div>`,
        )
        .join('');
    }
    const timeline = $('records-timeline');
    if (timeline && recordsPage) {
      timeline.innerHTML = (data.recent ?? []).length
        ? data.recent
            .map(
              (record) => `<div class="timeline-item">
                <span class="timeline-date">${record.date}</span>
                <span class="timeline-title">${escapeHtml(record.exercise)}</span>
                <span class="timeline-detail">${formatRecord(record)}</span>
              </div>`,
            )
            .join('')
        : `<p class="empty">No PRs in this window.</p>`;
    }
  } catch (err) {
    if (isStaleRequest(err)) return;
    if (home) home.innerHTML = '<p class="empty">Sync your data to see PRs.</p>';
  }
}
