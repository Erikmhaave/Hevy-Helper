import { csvEscape, dayKey, escapeHtml, round1, sortByDateDesc, todayKey } from './util.js';
import { exerciseKind, normalizeSet } from './sets.js';

const CSV_HEADER = [
  'date',
  'workout_id',
  'workout_title',
  'exercise',
  'exercise_template_id',
  'primary_muscle',
  'set_index',
  'set_type',
  'weight_kg',
  'reps',
  'rpe',
  'volume_kg',
  'duration_seconds',
  'distance_meters',
  'exercise_kind',
  'effective_weight_kg',
  'bodyweight_kg',
  'load_complete',
  'effective_sets',
  'is_working_set',
];

function finiteOrBlank(value) {
  if (value == null || value === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? number : '';
}

/** @param {import('../types.js').TrainingContext} ctx */
export function* exportCsvRows(ctx) {
  yield `${CSV_HEADER.join(',')}\n`;
  for (const workout of ctx.workouts) {
    const day = dayKey(workout.start_time) ?? '';
    const bodyweightKg = ctx.bodyweightKg(workout.start_time);
    for (const exercise of workout.exercises ?? []) {
      const stats = ctx.exerciseTotals(workout, exercise);
      const kind = exerciseKind(exercise, ctx.taxonomy.get(exercise.exercise_template_id));
      for (const [index, set] of (exercise.sets ?? []).entries()) {
        const normalized = normalizeSet(set, { kind, bodyweightKg });
        const row = [
          day,
          workout.id ?? '',
          workout.title ?? '',
          exercise.title ?? '',
          exercise.exercise_template_id ?? '',
          stats.muscles.primary ?? '',
          index,
          set.type ?? 'normal',
          finiteOrBlank(set.weight_kg),
          finiteOrBlank(set.reps),
          finiteOrBlank(set.rpe),
          normalized.counted && normalized.loadComplete ? round1(normalized.volumeKg) : '',
          finiteOrBlank(set.duration_seconds),
          finiteOrBlank(set.distance_meters),
          kind,
          normalized.loadComplete ? round1(normalized.weightKg) : '',
          normalized.bodyweightKg ?? '',
          normalized.loadComplete ? 'true' : 'false',
          round1(normalized.effectiveSets),
          normalized.counted ? 'true' : 'false',
        ];
        yield `${row.map(csvEscape).join(',')}\n`;
      }
    }
  }
}

/** @param {import('../types.js').TrainingContext} ctx */
export function exportCsv(ctx) {
  let output = '';
  for (const row of exportCsvRows(ctx)) output += row;
  return output;
}

function normalizedWorkout(workout) {
  return {
    ...workout,
    exercises: (workout.exercises ?? []).map((exercise) => ({
      ...exercise,
      sets: (exercise.sets ?? []).map((set, index) => ({ ...set, index: set.index ?? index, type: set.type ?? 'normal' })),
    })),
  };
}

function exportMetadata(cached) {
  return {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    timezone: 'UTC',
    units: { weight: 'kg', distance: 'm', duration: 's' },
    syncedAt: cached.syncedAt ?? null,
    lastCompleteSyncAt: cached.lastCompleteSyncAt ?? null,
    measurementsSyncedAt: cached.measurementsSyncedAt ?? null,
    templatesSyncedAt: cached.templatesSyncedAt ?? null,
    routinesSyncedAt: cached.routinesSyncedAt ?? null,
    profile: cached.profile ?? null,
  };
}

export function* exportJsonChunks(cached) {
  let prefix = '{';
  for (const [key, value] of Object.entries(exportMetadata(cached))) {
    yield `${prefix}${JSON.stringify(key)}:${JSON.stringify(value)}`;
    prefix = ',';
  }
  const collections = [
    ['workouts', sortByDateDesc(Array.isArray(cached.workouts) ? cached.workouts : []), normalizedWorkout],
    ['measurements', sortByDateDesc(Array.isArray(cached.measurements) ? cached.measurements : [], 'date'), (entry) => entry],
    ['templates', Array.isArray(cached.templates) ? cached.templates : [], (entry) => entry],
    ['routines', Array.isArray(cached.routines) ? cached.routines : [], (entry) => entry],
  ];
  for (const [key, entries, normalize] of collections) {
    yield `,${JSON.stringify(key)}:[`;
    let first = true;
    for (const entry of entries) {
      yield `${first ? '' : ','}${JSON.stringify(normalize(entry)) ?? 'null'}`;
      first = false;
    }
    yield ']';
  }
  yield '}';
}

export function exportJson(cached) {
  const workouts = sortByDateDesc(Array.isArray(cached.workouts) ? cached.workouts : []).map(normalizedWorkout);
  return JSON.stringify(
    {
      ...exportMetadata(cached),
      workouts,
      measurements: sortByDateDesc(Array.isArray(cached.measurements) ? cached.measurements : [], 'date'),
      templates: Array.isArray(cached.templates) ? cached.templates : [],
      routines: Array.isArray(cached.routines) ? cached.routines : [],
    },
    null,
    2,
  );
}

const REPORT_CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; padding: 32px; font: 15px/1.55 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background: #0f1115; color: #e7eaf0; }
main { max-width: 900px; margin: 0 auto; }
h1 { font-size: 26px; margin: 0 0 4px; }
h2 { font-size: 17px; margin: 32px 0 10px; padding-bottom: 6px; border-bottom: 1px solid #262b36; }
p.sub { color: #98a1b3; margin: 0 0 24px; font-size: 13px; }
table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #1e232d; }
th { color: #98a1b3; font-weight: 600; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
ul { margin: 8px 0; padding-left: 20px; }
li { margin: 4px 0; }
.badge { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #1c2430; color: #9fb4d8; font-size: 12px; }
.warn { color: #fbbf24; }
.good { color: #4ade80; }
footer { margin-top: 40px; color: #626b7d; font-size: 12px; }
@media print { body { background: #fff; color: #111; } h2 { border-color: #ddd; } th, td { border-color: #eee; } }
`;

function statRow(label, value, sub = '') {
  return `<tr><td>${escapeHtml(label)}</td><td class="num">${escapeHtml(value)}</td><td>${escapeHtml(sub)}</td></tr>`;
}

function table(headers, rows) {
  const head = headers.map((header) => `<th>${escapeHtml(header)}</th>`).join('');
  const body = rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

export function buildReportHtml({ overview, progress, balance, quality, goals, routines, records, compare, generatedAt = new Date().toISOString() }) {
  const sections = [];
  sections.push(`<h1>Hevy Helper training report</h1>
<p class="sub">Generated ${escapeHtml(generatedAt.slice(0, 16).replace('T', ' '))} · data synced ${escapeHtml(overview?.lastWorkout ?? 'never')}${
    quality?.stats?.syncedAt ? ` · cache ${escapeHtml(String(quality.stats.syncedAt).slice(0, 16).replace('T', ' '))}` : ''
  }</p>`);

  if (overview) {
    sections.push(`<h2>Lifetime</h2>${table(
      ['Metric', 'Value', 'Note'],
      [
        ['Workouts', String(overview.totalWorkouts), `since ${overview.firstWorkout?.slice(0, 10) ?? '—'}`],
        ['Volume', `${overview.totalVolumeKg} kg`, `${overview.totalSets} sets · ${overview.effectiveSets} effective`],
        ['Time', `${overview.totalMinutes} min`, `avg ${overview.avgDurationMin ?? '—'} min/session`],
        ['Frequency', `${overview.workoutsPerWeek}/wk`, `${overview.consistencyPct}% of weeks trained`],
        ['Streak', `${overview.currentWeekStreak} wk`, `longest ${overview.longestWeekStreak} wk`],
        ['Avg RPE', String(overview.avgRpe ?? '—'), `${overview.cardioMinutes} cardio minutes`],
      ],
    )}`);
  }

  if (compare?.deltas) {
    const row = (label, entry, unit) =>
      entry ? [label, `${entry.absolute > 0 ? '+' : ''}${entry.absolute} ${unit}`, entry.pct == null ? '—' : `${entry.pct > 0 ? '+' : ''}${entry.pct}%`] : [label, '—', '—'];
    sections.push(`<h2>Last ${compare.windowDays} days vs previous ${compare.windowDays}</h2>${table(
      ['Metric', 'Change', '%'],
      [
        row('Sessions', compare.deltas.sessions, ''),
        row('Volume', compare.deltas.volumeKg, 'kg'),
        row('Effective sets', compare.deltas.effectiveSets, ''),
        row('Minutes', compare.deltas.minutes, ''),
        row('Avg RPE', compare.deltas.avgRpe, ''),
      ],
    )}`);
  }

  if (balance?.muscles?.length) {
    const rows = balance.muscles
      .filter((entry) => entry.landmark)
      .slice(0, 12)
      .map((entry) => [
        entry.label,
        String(entry.weeklySets),
        `${entry.landmark.mev}/${entry.landmark.mav}/${entry.landmark.mrv}`,
        entry.status.label,
        entry.daysSince == null ? 'never' : `${entry.daysSince}d`,
      ]);
    sections.push(`<h2>Weekly sets per muscle</h2>${table(['Muscle', 'Sets/wk', 'MEV/MAV/MRV', 'Status', 'Since'], rows)}`);
  }

  if (progress?.composition) {
    const composition = progress.composition;
    sections.push(`<h2>Body composition</h2>${table(
      ['Metric', 'Value'],
      [
        ['Latest weight', composition.latestWeightKg == null ? '—' : `${composition.latestWeightKg} kg`],
        ['Body fat', composition.latestFatPercent == null ? '—' : `${composition.latestFatPercent}%`],
        ['Lean mass', composition.leanMassKg == null ? '—' : `${composition.leanMassKg} kg`],
        ['FFMI', composition.ffmi == null ? '—' : String(composition.ffmi)],
        ['Weight trend', progress.weight?.trend ? `${progress.weight.trend.slopeKgPerWeek} kg/wk` : '—'],
      ],
    )}`);
  }

  if (records?.length) {
    sections.push(`<h2>Recent personal records</h2>${table(
      ['Date', 'Exercise', 'Type', 'Value'],
      records.slice(0, 10).map((record) => [record.date, record.exercise, record.kind, String(record.value)]),
    )}`);
  }

  if (goals?.lifts?.length || goals?.bodyweight) {
    const rows = [];
    if (goals.bodyweight) rows.push(['Body weight', `${goals.bodyweight.currentKg} kg`, `${goals.bodyweight.targetKg} kg`, goals.bodyweight.status]);
    for (const lift of goals.lifts) {
      rows.push([lift.exercise, lift.currentE1rmKg == null ? '—' : `${lift.currentE1rmKg} kg`, `${lift.targetKg} kg`, lift.status]);
    }
    sections.push(`<h2>Goals</h2>${table(['Goal', 'Current', 'Target', 'Status'], rows)}`);
  }

  if (quality) {
    sections.push(`<h2>Data quality — ${quality.score}/100 (${quality.grade})</h2><ul>${quality.checks
      .map((entry) => `<li class="${entry.code}">${escapeHtml(entry.label)}: ${escapeHtml(entry.detail)}</li>`)
      .join('')}</ul>`);
  }

  if (routines?.available && routines.routines?.length) {
    sections.push(`<h2>Plan adherence</h2>${table(
      ['Routine', 'Sessions matched', 'Adherence', 'Last used'],
      routines.routines.map((routine) => [routine.title, String(routine.sessionsMatched), `${routine.adherencePct ?? '—'}%`, routine.lastUsed ?? '—']),
    )}`);
  }

  sections.push(`<footer>Hevy Helper · local-first · estimated 1RM figures use the mean of Epley, Brzycki and Lombardi, adjusted for RPE · generated ${escapeHtml(todayKey())}</footer>`);

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hevy Helper report</title><style>${REPORT_CSS}</style></head>
<body><main>${sections.join('\n')}</main></body></html>`;
}
