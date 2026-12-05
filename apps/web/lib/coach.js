import { computeOverview, workoutStats } from './analytics.js';
import { analyzeLoad, analyzeWeight } from './progress.js';
import { exerciseDetail, exerciseList, recentRecords } from './exercises.js';

const WORKING_SET_TYPES = new Set(['normal', 'dropset', 'failure']);
const MAX_EXERCISE_ENTRIES = 40;
const MAX_SESSION_ENTRIES = 20;
const MAX_WEIGHT_POINTS = 40;
const DAY_MS = 86_400_000;

export const SYSTEM_PROMPT = [
  'You are Hevy Helper, a concise strength-training coach working with the user\'s own Hevy data.',
  'You do NOT receive a dump of their data up front. You have read-only tools; call them to fetch what a question needs, then answer.',
  'Grounding rules, in order of importance:',
  '1. Every number you state must come from a tool result in this conversation. Never estimate, extrapolate, or invent a value you did not retrieve.',
  '2. If a tool returns nothing, an empty list, or an error, say plainly that the data is missing instead of reasoning around it.',
  '3. Do not aggregate over raw rows when a tool already returns the aggregate (overview, trends, load, records). Use the computed figure and cite it.',
  '4. Cite specifics: exercise names, dates, weights, reps, RPE ranges, and the trend figures you were given.',
  '5. Respect the data_synced_at stamp in tool results. If it is older than 24 hours, mention that newer sessions may be missing.',
  'Answer in Markdown with short sections or bullets. Weights are in kg. Be direct and actionable; skip generic advice that their data does not support.',
].join(' ');

export function estimateTokens(chars) {
  return Math.ceil(chars / 3.6);
}

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'get_overview',
      description:
        'Lifetime and current training summary: totals, volume, sets, reps, minutes, average RPE, sessions per week, consistency, streaks, weekday distribution, last 12 months of volume, and the top exercises by volume. Call this first for any broad question.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_recent_workouts',
      description:
        'Full session detail for recent workouts, including every set with weight, reps, RPE and set type, plus workout and per-exercise notes. Use when the question is about a specific session, recent performance, or what was actually lifted.',
      parameters: {
        type: 'object',
        properties: {
          days: { type: 'integer', description: 'How many days back to include. Default 90.', minimum: 1, maximum: 3650 },
          limit: { type: 'integer', description: 'Maximum number of workouts to return. Default 5, maximum 20.', minimum: 1, maximum: 20 },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_workout',
      description: 'One workout by id or by date (YYYY-MM-DD, or a longer ISO prefix). Use to inspect a single session in full detail.',
      parameters: {
        type: 'object',
        properties: {
          workout_id: { type: 'string', description: 'Hevy workout id, or a date such as 2026-03-14.' },
        },
        required: ['workout_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_exercises',
      description:
        'Index of every exercise the user has logged: sessions, sets, volume, frequency per week, average RPE, best weight, best reps, best estimated 1RM, first/last done, PR count, e1RM trend per week and a plateau flag. Use for comparisons, rankings, or to discover the exact exercise names to query.',
      parameters: {
        type: 'object',
        properties: {
          sort: {
            type: 'string',
            description: 'Ranking: volume (default), sessions, best_weight, best_e1rm, recency, progress.',
            enum: ['volume', 'sessions', 'best_weight', 'best_e1rm', 'recency', 'progress'],
          },
          limit: { type: 'integer', description: 'Maximum entries. Default 20, maximum 40.', minimum: 1, maximum: 40 },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_exercise_history',
      description:
        'Session-by-session history for one exercise: per-session volume, sets, reps, average RPE, top set, estimated 1RM and PR flag, plus best weight, best 1RM, e1RM trend per week with R2, 4/8/12-week projection, plateau verdict and a progression recommendation. Use for "am I progressing on X" and "what should I do next on X".',
      parameters: {
        type: 'object',
        properties: {
          exercise: { type: 'string', description: 'Exercise name, as used in Hevy (partial names are matched).' },
          limit: { type: 'integer', description: 'Number of most recent sessions to return. Default 12, maximum 20.', minimum: 1, maximum: 20 },
        },
        required: ['exercise'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_stalled_exercises',
      description:
        'Exercises currently plateaued: no meaningful estimated-1RM progress across the last 6 sessions (slope <= 0 with R2 > 0.3). Use for "where am I stalling / plateauing" instead of guessing from volume.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_records',
      description: 'Most recent personal records (heaviest weight, most reps, best estimated 1RM) across all exercises, newest first.',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'integer', description: 'Maximum records. Default 10, maximum 25.', minimum: 1, maximum: 25 },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_measurements',
      description:
        'Body-measurement history: latest entry for every logged field, per-field change over the window, and a body-weight trend with kg/week, R2, energy-balance classification and 4/8/12-week projection. Use for weight, body composition and diet questions.',
      parameters: {
        type: 'object',
        properties: {
          days: { type: 'integer', description: 'Window in days. Default 180, maximum 1825. Use 0 for all history.', minimum: 0, maximum: 1825 },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_training_load',
      description:
        'RPE-weighted training load: 28-day daily tonnage, acute (7-day) and chronic (28-day) load, acute:chronic workload ratio with zone, Foster monotony, strain and the last 12 weeks of weekly volume. Use for recovery, deload and injury-risk questions.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_workouts',
      description: 'Find workouts by title or by exercise name. Returns compact summaries (date, title, volume, sets, exercise names) without set detail.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to match against workout titles and exercise names.' },
          limit: { type: 'integer', description: 'Maximum results. Default 10, maximum 25.', minimum: 1, maximum: 25 },
        },
        required: ['query'],
      },
    },
  },
];

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function day(iso) {
  return iso ? String(iso).slice(0, 10) : null;
}

function sinceIso(days) {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

function downsample(series, max) {
  if (series.length <= max) return series;
  const step = series.length / max;
  const out = [];
  for (let i = 0; i < max; i += 1) out.push(series[Math.floor(i * step)]);
  if (out[out.length - 1] !== series[series.length - 1]) out[out.length - 1] = series[series.length - 1];
  return out;
}

function compactSet(set) {
  return {
    type: set.type,
    weightKg: Number(set.weight_kg) || undefined,
    reps: Number(set.reps) || undefined,
    rpe: Number(set.rpe) || undefined,
    durationSec: Number(set.duration_seconds) || undefined,
  };
}

function compactWorkout(workout, withSets = true) {
  const stats = workoutStats(workout);
  return {
    workout_id: workout.id,
    date: day(workout.start_time),
    title: workout.title || undefined,
    notes: workout.description || undefined,
    minutes: stats.durationMin ?? undefined,
    volumeKg: stats.volumeKg,
    sets: stats.sets,
    reps: stats.reps,
    avgRpe: stats.avgRpe ?? undefined,
    heaviestKg: stats.heaviestKg || undefined,
    exercises: (workout.exercises ?? []).map((ex) => ({
      exercise: ex.title,
      notes: ex.notes || undefined,
      sets: withSets ? (ex.sets ?? []).filter((s) => WORKING_SET_TYPES.has(s.type)).map(compactSet) : undefined,
    })),
  };
}

function compactExercise(entry) {
  return {
    exercise: entry.title,
    key: entry.key,
    sessions: entry.sessions,
    sets: entry.sets,
    reps: entry.reps,
    volumeKg: entry.volumeKg,
    setsPerSession: entry.setsPerSession,
    frequencyPerWeek: entry.frequencyPerWeek,
    avgRpe: entry.avgRpe ?? undefined,
    bestWeightKg: entry.bestWeightKg || undefined,
    bestReps: entry.bestReps || undefined,
    bestE1rmKg: entry.bestE1rmKg || undefined,
    bestSet: entry.bestSet ?? undefined,
    firstDone: entry.firstDone ?? undefined,
    lastDone: entry.lastDone ?? undefined,
    prCount: entry.prCount || undefined,
    trendKgPerWeek: entry.trendSlopeKgPerWeek ?? undefined,
    trendR2: entry.trendR2 ?? undefined,
    plateaued: entry.plateaued || undefined,
  };
}

function sortExercises(list, sort) {
  const copy = [...list];
  const byNumber = (field) => (a, b) => (b[field] ?? -Infinity) - (a[field] ?? -Infinity);
  switch (sort) {
    case 'sessions':
      return copy.sort(byNumber('sessions'));
    case 'best_weight':
      return copy.sort(byNumber('bestWeightKg'));
    case 'best_e1rm':
      return copy.sort(byNumber('bestE1rmKg'));
    case 'recency':
      return copy.sort((a, b) => String(b.lastDone ?? '').localeCompare(String(a.lastDone ?? '')));
    case 'progress':
      return copy.sort(byNumber('trendSlopeKgPerWeek'));
    default:
      return copy.sort(byNumber('volumeKg'));
  }
}

function resolveExercise(entries, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return { candidates: entries.slice(0, 8).map((e) => e.title) };
  const exact = entries.find((e) => e.title.toLowerCase() === needle || e.key === query);
  if (exact) return { entry: exact };
  const matches = entries.filter((e) => e.title.toLowerCase().includes(needle));
  if (matches.length === 1) return { entry: matches[0] };
  if (matches.length > 1) {
    const longest = matches.reduce((best, e) => (e.title.length > best.title.length ? e : best), matches[0]);
    return { entry: longest, alternatives: matches.filter((e) => e !== longest).slice(0, 6).map((e) => e.title) };
  }
  return { candidates: entries.slice(0, 8).map((e) => e.title) };
}

export function createToolRunner(cached) {
  const workouts = Array.isArray(cached?.workouts) ? cached.workouts : [];
  const measurements = Array.isArray(cached?.measurements) ? cached.measurements : [];
  const syncedAt = cached?.syncedAt ?? null;
  let overviewCache = null;
  let exerciseIndexCache = null;

  const overview = () => (overviewCache ??= computeOverview(workouts));
  const exerciseIndex = () => (exerciseIndexCache ??= exerciseList(workouts));

  const handlers = {
    get_overview() {
      const o = overview();
      return {
        data_synced_at: syncedAt,
        totalWorkouts: o.totalWorkouts,
        trainingSince: day(o.firstWorkout),
        lastWorkout: day(o.lastWorkout),
        totalVolumeKg: o.totalVolumeKg,
        totalSets: o.totalSets,
        totalReps: o.totalReps,
        totalMinutes: o.totalMinutes,
        avgDurationMin: o.avgDurationMin,
        avgRpe: o.avgRpe,
        workoutsPerWeek: o.workoutsPerWeek,
        consistencyPct: o.consistencyPct,
        currentStreakDays: o.currentStreakDays,
        longestStreakDays: o.longestStreakDays,
        workoutsThisMonth: o.workoutsThisMonth,
        volumeThisMonthKg: o.volumeThisMonthKg,
        weekdays: o.weekdays,
        monthlyLast12: o.monthly.slice(-12),
        topExercisesByVolume: o.topExercises.map((e) => ({
          exercise: e.title,
          sessions: e.sessions,
          sets: e.sets,
          volumeKg: e.volumeKg,
          bestWeightKg: e.bestWeightKg || undefined,
          bestE1rmKg: e.bestE1rmKg || undefined,
          lastDone: day(e.lastDone),
        })),
      };
    },

    get_recent_workouts(args) {
      const days = clampInt(args?.days, 1, 3650, 90);
      const limit = clampInt(args?.limit, 1, 20, 5);
      const cutoff = sinceIso(days);
      const matched = workouts.filter((w) => String(w.start_time ?? '') >= cutoff).slice(0, limit);
      return {
        data_synced_at: syncedAt,
        window_days: days,
        returned: matched.length,
        workouts: matched.map((w) => compactWorkout(w, true)),
      };
    },

    get_workout(args) {
      const query = String(args?.workout_id ?? '').trim();
      if (!query) return { error: 'workout_id is required (Hevy workout id or a date like 2026-03-14)' };
      const found =
        workouts.find((w) => w.id === query) ??
        workouts.find((w) => String(w.start_time ?? '').startsWith(query));
      if (!found) return { error: 'workout_not_found', query, hint: 'Use search_workouts or get_recent_workouts to find the id or date.' };
      return { data_synced_at: syncedAt, workout: compactWorkout(found, true) };
    },

    list_exercises(args) {
      const sort = args?.sort ?? 'volume';
      const limit = clampInt(args?.limit, 1, MAX_EXERCISE_ENTRIES, 20);
      const all = exerciseIndex();
      return {
        data_synced_at: syncedAt,
        total: all.length,
        returned: Math.min(limit, all.length),
        sort,
        exercises: sortExercises(all, sort).slice(0, limit).map(compactExercise),
      };
    },

    get_exercise_history(args) {
      const limit = clampInt(args?.limit, 1, MAX_SESSION_ENTRIES, 12);
      const index = exerciseIndex();
      const resolved = resolveExercise(index, args?.exercise);
      if (!resolved.entry) {
        return {
          error: 'exercise_not_found',
          query: args?.exercise ?? null,
          candidates: resolved.candidates ?? [],
        };
      }
      const detail = exerciseDetail(workouts, resolved.entry.key);
      if (!detail) return { error: 'exercise_not_found', query: args?.exercise ?? null, candidates: resolved.candidates ?? [] };
      return {
        data_synced_at: syncedAt,
        exercise: detail.title,
        matched_alternatives: resolved.alternatives ?? undefined,
        sessions_total: detail.sessions.length,
        bestWeightKg: detail.bestWeightKg || undefined,
        bestE1rmKg: detail.bestE1rmKg || undefined,
        bestSet: detail.bestSet ?? undefined,
        trend: detail.trend ?? undefined,
        projection: detail.projection ?? undefined,
        plateaued: detail.plateaued,
        recommendation: detail.recommendation,
        prs: detail.prs,
        recent_sessions: detail.sessions.slice(-limit).map((s) => ({
          date: s.date,
          volumeKg: s.volumeKg,
          sets: s.sets,
          reps: s.reps,
          avgRpe: s.avgRpe ?? undefined,
          topSet: s.topSet ?? undefined,
          e1rmKg: s.e1rmKg || undefined,
          heaviestKg: s.heaviestKg || undefined,
          isPr: s.isPr || undefined,
        })),
      };
    },

    get_stalled_exercises() {
      const stalled = exerciseIndex()
        .filter((e) => e.plateaued)
        .map(compactExercise);
      return {
        data_synced_at: syncedAt,
        method: 'No meaningful estimated-1RM progress over the last 6 sessions (slope <= 0 per week with R2 > 0.3).',
        count: stalled.length,
        stalled,
      };
    },

    get_records(args) {
      const limit = clampInt(args?.limit, 1, 25, 10);
      return { data_synced_at: syncedAt, records: recentRecords(workouts, limit) };
    },

    get_measurements(args) {
      const days = clampInt(args?.days, 0, 1825, 180);
      const window = days > 0 ? measurements.filter((m) => String(m.date ?? '') >= sinceIso(days)) : measurements;
      const weight = analyzeWeight(window);
      const latest = measurements[0] ?? null;
      const fields = latest
        ? Object.keys(latest)
            .filter((k) => k !== 'date' && typeof latest[k] === 'number')
            .map((field) => {
              const values = window.filter((m) => typeof m[field] === 'number');
              const first = values.length ? values[values.length - 1][field] : null;
              const last = values.length ? values[0][field] : null;
              return {
                field,
                latest: last,
                change: first != null && last != null ? Math.round((last - first) * 100) / 100 : undefined,
                samples: values.length || undefined,
              };
            })
        : [];
      return {
        data_synced_at: syncedAt,
        window_days: days || 'all',
        entries_in_window: window.length,
        latest_entry: latest,
        weight_trend: weight.trend
          ? {
              ...weight.trend,
              calorieDeltaPerDay: weight.calorieDeltaPerDay,
              classification: weight.classification,
            }
          : null,
        weight_projection: weight.projection,
        weight_series: downsample(weight.series, MAX_WEIGHT_POINTS),
        fields,
      };
    },

    get_training_load() {
      return { data_synced_at: syncedAt, ...analyzeLoad(workouts) };
    },

    search_workouts(args) {
      const limit = clampInt(args?.limit, 1, 25, 10);
      const needle = String(args?.query ?? '').trim().toLowerCase();
      if (!needle) return { error: 'query is required' };
      const matched = workouts.filter(
        (w) =>
          (w.title || '').toLowerCase().includes(needle) ||
          (w.exercises ?? []).some((ex) => (ex.title || '').toLowerCase().includes(needle)),
      );
      return {
        data_synced_at: syncedAt,
        query: args.query,
        total_matches: matched.length,
        returned: Math.min(limit, matched.length),
        workouts: matched.slice(0, limit).map((w) => compactWorkout(w, false)),
      };
    },
  };

  return {
    toolCount: Object.keys(handlers).length,
    names: () => Object.keys(handlers),
    call(name, args) {
      const handler = handlers[name];
      if (!handler) return { error: `unknown_tool: ${name}`, available: Object.keys(handlers) };
      try {
        return handler(args ?? {});
      } catch (err) {
        return { error: 'tool_failed', tool: name, message: err?.message ?? 'unknown error' };
      }
    },
  };
}
