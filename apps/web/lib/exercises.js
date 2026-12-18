import { dayKey, round1, todayKey, addDays, daysBetween, sortByDateAsc } from './util.js';
import { exerciseKeyOf, exerciseTotalsByKey } from './context.js';
import { warmupRamp, MAX_1RM_REPS } from './strength.js';
import { linearRegression } from './progress.js';

const PLATEAU_WINDOW = 6;
const VOLUME_PLATEAU_WINDOW = 4;
const TARGET_REP_BAND = { low: 8, high: 12 };
const MIN_WEIGHT_INCREMENT_KG = 2.5;
const DELOAD_AFTER_FAILED_SESSIONS = 3;
const DELOAD_FACTOR = 0.9;

/** @param {import('../types.js').TrainingContext} ctx */
export function buildExerciseIndex(ctx) {
  if (ctx._exerciseIndex) return ctx._exerciseIndex;
  /** @type {Map<string, import('../types.js').ExerciseRecord>} */
  const index = new Map();
  const chronological = sortByDateAsc(ctx.workouts);

  for (const workout of chronological) {
    const day = dayKey(workout.start_time);
    if (!day) continue;
    for (const [key, stats] of exerciseTotalsByKey(ctx, workout)) {
      /** @type {import('../types.js').ExerciseRecord} */
      const entry = index.get(key) ?? {
        key,
        title: stats.title,
        templateId: stats.templateId,
        kind: stats.kind,
        muscles: stats.muscles,
        sessions: [],
        bestWeightKg: 0,
        bestReps: 0,
        bestE1rmKg: 0,
        bestSet: null,
        bestVolumeKg: 0,
        firstDone: null,
        lastDone: null,
        prs: [],
      };
      const session = {
        date: day,
        workoutId: workout.id,
        workoutTitle: workout.title ?? null,
        volumeKg: stats.volumeKg,
        sets: stats.sets,
        effectiveSets: stats.effectiveSets,
        reps: stats.reps,
        avgRpe: stats.avgRpe,
        topSet: stats.topSet,
        topReps: stats.topReps,
        e1rmKg: stats.e1rmKg,
        heaviestKg: stats.heaviestKg,
        heaviestSet: stats.heaviestSet,
        repSet: stats.repSet,
        kind: stats.kind,
        isPr: false,
        prKinds: /** @type {string[]} */ ([]),
      };
      const pushPr = (kind, value, extra = {}) => {
        entry.prs.push({ date: day, kind, value: round1(value), workoutId: workout.id, ...extra });
        session.prKinds.push(kind);
      };
      if (stats.heaviestKg > entry.bestWeightKg) {
        const previous = entry.bestWeightKg;
        entry.bestWeightKg = stats.heaviestKg;
        pushPr('weight', stats.heaviestKg, { previous, reps: stats.heaviestSet?.reps ?? null });
      }
      if (stats.topReps > entry.bestReps && stats.heaviestKg > 0) {
        entry.bestReps = stats.topReps;
        pushPr('reps', stats.topReps, { weightKg: stats.repSet?.weightKg ?? null });
      }
      if (stats.e1rmKg > entry.bestE1rmKg) {
        const previous = entry.bestE1rmKg;
        entry.bestE1rmKg = stats.e1rmKg;
        pushPr('e1rm', stats.e1rmKg, { weightKg: stats.topSet?.weightKg ?? null, reps: stats.topSet?.reps ?? null, previous });
        entry.bestSet = stats.topSet;
      }
      if (stats.volumeKg > entry.bestVolumeKg && stats.sets > 0) {
        const previous = entry.bestVolumeKg;
        entry.bestVolumeKg = stats.volumeKg;
        if (previous > 0) pushPr('sessionVolume', stats.volumeKg, { previous });
      }
      if (session.prKinds.length) session.isPr = true;
      entry.sessions.push(session);
      if (!entry.firstDone || day < entry.firstDone) entry.firstDone = day;
      if (!entry.lastDone || day > entry.lastDone) entry.lastDone = day;
      index.set(key, entry);
    }
  }

  ctx._exerciseIndex = index;
  return index;
}

function timeX(day) {
  return -Math.abs(daysBetween(day, todayKey()));
}

function trendFor(sessions, field) {
  const points = sessions
    .filter((session) => session[field] > 0)
    .map((session) => ({ x: timeX(session.date), y: session[field] }));
  if (points.length < 3) return null;
  const reg = linearRegression(points);
  return { slopePerWeek: round1(reg.slope * 7), r2: Math.round(reg.r2 * 1000) / 1000, n: points.length };
}

function detectE1rmPlateau(sessions) {
  const recent = sessions.filter((session) => session.e1rmKg > 0).slice(-PLATEAU_WINDOW);
  if (recent.length < PLATEAU_WINDOW) return null;
  const points = recent.map((session) => ({ x: timeX(session.date), y: session.e1rmKg }));
  const reg = linearRegression(points);
  const slopePerWeek = reg.slope * 7;
  const flat = recent.every((session) => session.e1rmKg === recent[0].e1rmKg);
  if (!(slopePerWeek <= 0.05 && (flat || reg.r2 > 0.3))) return null;
  const best = Math.max(...recent.map((session) => session.e1rmKg));
  const latest = recent[recent.length - 1].e1rmKg;
  return {
    kind: 'e1rm',
    slopePerWeek: round1(slopePerWeek),
    r2: flat ? 1 : Math.round(reg.r2 * 1000) / 1000,
    bestE1rmKg: best,
    latestE1rmKg: round1(latest),
    sessions: recent.length,
  };
}

function detectVolumePlateau(sessions) {
  const recent = sessions.filter((session) => session.volumeKg > 0).slice(-VOLUME_PLATEAU_WINDOW);
  if (recent.length < VOLUME_PLATEAU_WINDOW) return null;
  const volumes = recent.map((session) => session.volumeKg);
  const peak = Math.max(...volumes);
  const low = Math.min(...volumes);
  const latest = volumes[volumes.length - 1];
  const flat = peak > 0 && (peak - low) / peak <= 0.05;
  const dropped = latest < peak * 0.95;
  if (!flat && !dropped) return null;
  return {
    kind: 'volume',
    peakVolumeKg: peak,
    latestVolumeKg: latest,
    dropPct: round1(((peak - latest) / peak) * 100),
    sessions: recent.length,
  };
}

export function exerciseProgression(entry) {
  const sessions = entry.sessions.filter((session) => session.sets > 0);
  if (!sessions.length) {
    return {
      status: 'no-data',
      targetWeightKg: null,
      targetReps: null,
      failStreak: 0,
      message: 'Log weighted sets to unlock progression tracking.',
    };
  }
  const last = sessions[sessions.length - 1];
  const kind = last.kind ?? entry.kind;
  if (kind === 'timed' || kind === 'distance') {
    return {
      status: 'no-data',
      targetWeightKg: null,
      targetReps: null,
      failStreak: 0,
      message: 'Use duration or distance targets for this exercise instead of rep-based load progression.',
    };
  }
  const weightOf = (session) => session.topSet?.weightKg ?? 0;
  const repsOf = (session) => session.topSet?.reps ?? session.topReps ?? 0;
  const topWeight = weightOf(last);
  const topReps = repsOf(last);
  if (topReps <= 0) {
    return {
      status: 'no-data',
      targetWeightKg: null,
      targetReps: null,
      failStreak: 0,
      message: 'Log reps with your working sets to unlock progression tracking.',
    };
  }

  let failStreak = topReps < TARGET_REP_BAND.high ? 1 : 0;
  for (let index = sessions.length - 2; index >= 0; index -= 1) {
    const previous = sessions[index];
    const newer = sessions[index + 1];
    if (weightOf(previous) !== topWeight || weightOf(newer) !== topWeight || repsOf(previous) !== repsOf(newer)) break;
    failStreak += 1;
  }

  if (topWeight <= 0) {
    if (topReps >= TARGET_REP_BAND.high) {
      return {
        status: 'add_weight',
        targetWeightKg: MIN_WEIGHT_INCREMENT_KG,
        targetReps: TARGET_REP_BAND.low,
        failStreak,
        message: `Bodyweight top set reached ${topReps} reps — add ${MIN_WEIGHT_INCREMENT_KG} kg external load and aim for ${TARGET_REP_BAND.low}.`,
      };
    }
    const targetReps = Math.min(TARGET_REP_BAND.high, topReps + 1);
    return {
      status: 'add_reps',
      targetWeightKg: 0,
      targetReps,
      failStreak,
      message: `Bodyweight or unweighted work: aim for ${targetReps} reps per set, then add load at ${TARGET_REP_BAND.high}.`,
    };
  }

  const assisted = kind === 'assisted';
  if (failStreak >= DELOAD_AFTER_FAILED_SESSIONS) {
    const deloadWeight = assisted
      ? round1(topWeight + Math.max(MIN_WEIGHT_INCREMENT_KG, topWeight * (1 - DELOAD_FACTOR)))
      : round1(Math.floor((topWeight * DELOAD_FACTOR) / MIN_WEIGHT_INCREMENT_KG) * MIN_WEIGHT_INCREMENT_KG);
    return {
      status: 'deload',
      targetWeightKg: deloadWeight,
      targetReps: TARGET_REP_BAND.low,
      failStreak,
      message: assisted
        ? `${failStreak} sessions stuck at ${topWeight} kg assistance — increase assistance to ${deloadWeight} kg for ${TARGET_REP_BAND.low} reps.`
        : `${failStreak} sessions stuck at ${topWeight} kg — deload to ${deloadWeight} kg for ${TARGET_REP_BAND.low} reps and build back up.`,
    };
  }

  if (topReps >= TARGET_REP_BAND.high) {
    const next = assisted ? Math.max(0, round1(topWeight - MIN_WEIGHT_INCREMENT_KG)) : round1(topWeight + MIN_WEIGHT_INCREMENT_KG);
    return {
      status: 'add_weight',
      targetWeightKg: next,
      targetReps: TARGET_REP_BAND.low,
      failStreak,
      message: assisted
        ? `Top set reached ${topReps} reps with ${topWeight} kg assistance — reduce assistance to ${next} kg and aim for ${TARGET_REP_BAND.low}.`
        : `Top set reached ${topReps} reps at ${topWeight} kg — add ${MIN_WEIGHT_INCREMENT_KG} kg and aim for ${TARGET_REP_BAND.low}.`,
    };
  }

  const targetReps = Math.min(TARGET_REP_BAND.high, topReps + 1);
  return {
    status: 'add_rep',
    targetWeightKg: topWeight,
    targetReps,
    failStreak,
    message: `Stay at ${topWeight} kg and add a rep: target ${targetReps} reps before increasing weight.`,
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function exerciseList(ctx) {
  const index = buildExerciseIndex(ctx);
  const today = todayKey();
  const frequencyCutoff = addDays(today, -182);
  const out = [];
  for (const entry of index.values()) {
    const sessions = entry.sessions;
    const totalSets = sessions.reduce((total, session) => total + session.sets, 0);
    const totalEffective = sessions.reduce((total, session) => total + session.effectiveSets, 0);
    const totalReps = sessions.reduce((total, session) => total + session.reps, 0);
    const totalVolume = sessions.reduce((total, session) => total + session.volumeKg, 0);
    const FREQ_WINDOW_DAYS = 183;
    const recent = sessions.filter((session) => session.date >= frequencyCutoff && session.date <= today);
    const spanDays = entry.firstDone
      ? Math.min(FREQ_WINDOW_DAYS, Math.max(7, daysBetween(entry.firstDone, today) + 1))
      : FREQ_WINDOW_DAYS;
    const trend = trendFor(sessions, 'e1rmKg');
    const rpeValues = sessions.filter((session) => session.avgRpe != null).map((session) => session.avgRpe ?? 0);
    const e1rmPlateau = detectE1rmPlateau(sessions);
    const volumePlateau = detectVolumePlateau(sessions);
    const progression = exerciseProgression(entry);
    const lastSession = sessions[sessions.length - 1];
    out.push({
      key: entry.key,
      title: entry.title,
      templateId: entry.templateId,
      kind: entry.kind,
      muscles: entry.muscles,
      primaryMuscle: entry.muscles.primary,
      secondaryMuscles: entry.muscles.secondary,
      sessions: sessions.length,
      sets: totalSets,
      effectiveSets: round1(totalEffective),
      reps: totalReps,
      volumeKg: Math.round(totalVolume),
      setsPerSession: sessions.length ? round1(totalSets / sessions.length) : 0,
      frequencyPerWeek: round1(recent.length / (spanDays / 7)),
      frequencyWindowDays: spanDays,
      avgRpe: rpeValues.length ? round1(rpeValues.reduce((total, value) => total + value, 0) / rpeValues.length) : null,
      bestWeightKg: round1(entry.bestWeightKg),
      bestReps: entry.bestReps,
      bestE1rmKg: round1(entry.bestE1rmKg),
      bestSet: entry.bestSet,
      bestVolumeKg: Math.round(entry.bestVolumeKg),
      firstDone: entry.firstDone,
      lastDone: entry.lastDone,
      daysSince: entry.lastDone ? daysBetween(entry.lastDone, todayKey()) : null,
      prCount: sessions.filter((session) => session.isPr).length,
      trendSlopeKgPerWeek: trend ? trend.slopePerWeek : null,
      trendR2: trend ? trend.r2 : null,
      plateaued: !!e1rmPlateau,
      e1rmPlateau,
      volumePlateau,
      stalled: !!(e1rmPlateau || volumePlateau),
      progression,
      nextTarget: progression.status === 'no-data' ? null : { weightKg: progression.targetWeightKg, reps: progression.targetReps },
      lastSession: lastSession
        ? {
            date: lastSession.date,
            topSet: lastSession.topSet,
            volumeKg: lastSession.volumeKg,
            sets: lastSession.sets,
            avgRpe: lastSession.avgRpe,
            topReps: lastSession.topReps,
          }
        : null,
    });
  }
  return out.sort((a, b) => b.volumeKg - a.volumeKg);
}

/** @param {import('../types.js').TrainingContext} ctx */
export function findExerciseEntry(ctx, key) {
  return buildExerciseIndex(ctx).get(key) ?? null;
}

/** @param {import('../types.js').TrainingContext} ctx */
export function resolveExerciseKey(ctx, query) {
  const list = exerciseList(ctx);
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return { candidates: list.slice(0, 8).map((entry) => entry.title) };
  const exactKey = list.find((entry) => entry.key === query);
  if (exactKey) return { entry: exactKey };
  const exactTitles = list.filter((entry) => entry.title.toLowerCase() === needle);
  if (exactTitles.length === 1) return { entry: exactTitles[0] };
  if (exactTitles.length > 1) {
    return { ambiguous: true, candidates: exactTitles.slice(0, 8).map((entry) => `${entry.title} (${entry.key})`) };
  }
  const matches = list.filter((entry) => entry.title.toLowerCase().includes(needle));
  if (matches.length === 1) return { entry: matches[0] };
  if (matches.length > 1) {
    return { ambiguous: true, candidates: matches.slice(0, 8).map((entry) => `${entry.title} (${entry.key})`) };
  }
  return { candidates: list.slice(0, 8).map((entry) => entry.title) };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function exerciseDetailFor(ctx, key, { sessionLimit = 60 } = {}) {
  const entry = findExerciseEntry(ctx, key);
  if (!entry) return null;
  const sessions = entry.sessions.slice(-sessionLimit);
  const trend = trendFor(entry.sessions, 'e1rmKg');
  const last = entry.sessions[entry.sessions.length - 1];
  const projection = trend
    ? [4, 8, 12].map((weeks) => ({
        weeks,
        e1rmKg: last && last.e1rmKg > 0 ? round1(last.e1rmKg + trend.slopePerWeek * weeks) : null,
      }))
    : null;
  const progression = exerciseProgression(entry);
  const e1rmPlateau = detectE1rmPlateau(entry.sessions);
  const volumePlateau = detectVolumePlateau(entry.sessions);
  const bestSet = entry.bestSet;
  const topWeight = last?.topSet?.weightKg ?? 0;

  return {
    key: entry.key,
    title: entry.title,
    templateId: entry.templateId,
    kind: entry.kind,
    muscles: entry.muscles,
    sessions,
    totalSessions: entry.sessions.length,
    prs: entry.prs.slice(-16).reverse(),
    e1rmSeries: entry.sessions.filter((session) => session.e1rmKg > 0).map((session) => ({ date: session.date, e1rmKg: session.e1rmKg })),
    weightSeries: entry.sessions.filter((session) => session.topSet).map((session) => ({ date: session.date, weightKg: session.topSet?.weightKg ?? 0 })),
    repsSeries: entry.sessions.filter((session) => session.topReps > 0).map((session) => ({ date: session.date, reps: session.topReps })),
    volumeSeries: entry.sessions.map((session) => ({ date: session.date, volumeKg: session.volumeKg, sets: session.sets, effectiveSets: session.effectiveSets })),
    trend: trend ? { slopeKgPerWeek: trend.slopePerWeek, r2: trend.r2, n: trend.n } : null,
    projection,
    bestWeightKg: round1(entry.bestWeightKg),
    bestE1rmKg: round1(entry.bestE1rmKg),
    bestSet,
    bestVolumeKg: Math.round(entry.bestVolumeKg),
    plateaued: !!(e1rmPlateau || volumePlateau),
    e1rmPlateau,
    volumePlateau,
    progression,
    recommendation: progression.message,
    e1rmBand: last?.topSet?.band ?? null,
    warmup: topWeight > 0 ? warmupRamp(topWeight) : [],
    lastWorkingWeightKg: topWeight > 0 ? round1(topWeight) : null,
    lastDone: entry.lastDone,
    maxReps: MAX_1RM_REPS,
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function recentRecords(ctx, limit = 8) {
  return recordTimeline(ctx, { limit });
}

/** @param {import('../types.js').TrainingContext} ctx */
export function recordTimeline(ctx, { limit = 20, days = 0, kind = null } = {}) {
  const cutoff = days > 0 ? addDays(todayKey(), -days) : null;
  const out = [];
  for (const entry of buildExerciseIndex(ctx).values()) {
    for (const pr of entry.prs) {
      if (cutoff && pr.date < cutoff) continue;
      if (kind && pr.kind !== kind) continue;
      out.push({ exercise: entry.title, key: entry.key, muscles: entry.muscles, ...pr });
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
}

/** @param {import('../types.js').TrainingContext} ctx */
export function allTimeRecords(ctx) {
  const out = [];
  for (const entry of buildExerciseIndex(ctx).values()) {
    if (!entry.sessions.length) continue;
    out.push({
      key: entry.key,
      exercise: entry.title,
      muscles: entry.muscles,
      bestWeightKg: round1(entry.bestWeightKg),
      bestReps: entry.bestReps,
      bestE1rmKg: round1(entry.bestE1rmKg),
      bestSet: entry.bestSet,
      bestVolumeKg: Math.round(entry.bestVolumeKg),
      sessions: entry.sessions.length,
      lastDone: entry.lastDone,
      firstDone: entry.firstDone,
      prCount: entry.prs.length,
    });
  }
  return out.sort((a, b) => b.bestE1rmKg - a.bestE1rmKg || b.bestWeightKg - a.bestWeightKg);
}

/** @param {import('../types.js').TrainingContext} ctx */
export function personalRecordsFor(ctx, key) {
  const entry = findExerciseEntry(ctx, key);
  if (!entry) return null;
  const byKind = {};
  for (const pr of entry.prs) {
    byKind[pr.kind] = pr;
  }
  return {
    key: entry.key,
    exercise: entry.title,
    bestWeightKg: round1(entry.bestWeightKg),
    bestReps: entry.bestReps,
    bestE1rmKg: round1(entry.bestE1rmKg),
    bestVolumeKg: Math.round(entry.bestVolumeKg),
    latestByKind: byKind,
    history: entry.prs.slice().reverse(),
  };
}
