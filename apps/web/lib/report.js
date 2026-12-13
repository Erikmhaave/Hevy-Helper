import { csvEscape, dayKey, escapeHtml, round1, todayKey } from './util.js';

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
];

/** @param {import('../types.js').TrainingContext} ctx */
export function exportCsv(ctx) {
  const rows = [CSV_HEADER.join(',')];
  for (const workout of ctx.workouts) {
    const day = dayKey(workout.start_time) ?? '';
    for (const exercise of workout.exercises ?? []) {
      const stats = ctx.exerciseTotals(workout, exercise);
      (exercise.sets ?? []).forEach((set, index) => {
        const weight = Number(set.weight_kg) || 0;
        const reps = Number(set.reps) || 0;
        rows.push(
          [
            day,
            workout.id ?? '',
            workout.title ?? '',
            exercise.title ?? '',
            exercise.exercise_template_id ?? '',
            stats.muscles.primary ?? '',
            index,
            set.type ?? 'normal',
            weight || '',
            reps || '',
            set.rpe ?? '',
            weight && reps ? round1(weight * reps) : '',
            set.duration_seconds ?? '',
            set.distance_meters ?? '',
          ]
            .map(csvEscape)
            .join(','),
        );
      });
    }
  }
  return `${rows.join('\n')}\n`;
}

export function exportJson(cached) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      syncedAt: cached.syncedAt ?? null,
      profile: cached.profile ?? null,
      workouts: cached.workouts ?? [],
      measurements: cached.measurements ?? [],
      templates: cached.templates ?? [],
      routines: cached.routines ?? [],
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
