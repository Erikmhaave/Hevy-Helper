import { estimate1rm, linearRegression } from './progress.js';

const WORKING_SET_TYPES = new Set(['normal', 'dropset', 'failure']);
const PROJECTION_WEEKS = [4, 8, 12];
const PLATEAU_WINDOW = 6;

function timeX(iso) {
  return -((Date.now() - new Date(iso).getTime()) / 86_400_000);
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

export function exerciseKey(ex) {
  return ex.exercise_template_id ? `id:${ex.exercise_template_id}` : `title:${ex.title}`;
}

function emptyAgg(ex, key) {
  return {
    key,
    title: ex.title,
    templateId: ex.exercise_template_id ?? null,
    sessionMap: new Map(),
    bestWeightKg: 0,
    bestReps: 0,
    bestE1rmKg: 0,
    bestSet: null,
    firstDone: null,
    lastDone: null,
    prs: [],
  };
}

function sessionStatsFor(ex, sets, date) {
  let volume = 0;
  let sets_ = 0;
  let reps = 0;
  let rpeSum = 0;
  let rpeCount = 0;
  let topSet = null;
  let sessionE1rm = 0;
  let heaviest = 0;
  let topRepsSet = 0;
  for (const set of sets) {
    if (!WORKING_SET_TYPES.has(set.type)) continue;
    const weight = Number(set.weight_kg) || 0;
    const r = Number(set.reps) || 0;
    sets_ += 1;
    reps += r;
    volume += weight * r;
    if (weight > heaviest) heaviest = weight;
    const rpe = Number(set.rpe);
    if (Number.isFinite(rpe) && rpe > 0) {
      rpeSum += rpe;
      rpeCount += 1;
    }
    const e1rm = estimate1rm(weight, r);
    if (e1rm != null && e1rm > sessionE1rm) {
      sessionE1rm = e1rm;
      topSet = { weightKg: weight, reps: r, rpe: rpe > 0 ? rpe : null };
    }
    if (!topRepsSet || r > topRepsSet) topRepsSet = r;
  }
  return {
    date,
    title: ex.title,
    volumeKg: Math.round(volume),
    sets: sets_,
    reps,
    avgRpe: rpeCount ? round1(rpeSum / rpeCount) : null,
    topSet,
    topReps: topRepsSet,
    e1rmKg: round1(sessionE1rm),
    heaviestKg: round1(heaviest),
  };
}

function buildIndex(workouts) {
  const sorted = [...workouts].sort((a, b) => new Date(a.start_time) - new Date(b.start_time));
  const index = new Map();
  for (const w of sorted) {
    for (const ex of w.exercises ?? []) {
      const key = exerciseKey(ex);
      if (!ex.title && !ex.exercise_template_id) continue;
      const agg = index.get(key) ?? emptyAgg(ex, key);
      const date = w.start_time?.slice(0, 10) ?? null;
      if (!date) continue;
      const stats = sessionStatsFor(ex, ex.sets ?? [], date);
      agg.sessionMap.set(w.id + '|' + date, { workoutId: w.id, workoutTitle: w.title, ...stats });
      if (!agg.firstDone || date < agg.firstDone) agg.firstDone = date;
      if (!agg.lastDone || date > agg.lastDone) agg.lastDone = date;
      for (const set of ex.sets ?? []) {
        if (!WORKING_SET_TYPES.has(set.type)) continue;
        const weight = Number(set.weight_kg) || 0;
        const r = Number(set.reps) || 0;
        if (weight > agg.bestWeightKg) {
          agg.bestWeightKg = weight;
          agg.prs.push({ date, type: 'weight', value: round1(weight), reps: r });
        }
        if (weight > 0 && r > agg.bestReps) {
          agg.bestReps = r;
          agg.prs.push({ date, type: 'reps', value: r, weightKg: round1(weight) });
        }
        const e1rm = estimate1rm(weight, r);
        if (e1rm != null && e1rm > agg.bestE1rmKg) {
          agg.bestE1rmKg = e1rm;
          agg.prs.push({ date, type: 'e1rm', value: round1(e1rm), weightKg: round1(weight), reps: r });
        }
        if (e1rm != null && (!agg.bestSet || weight > agg.bestSet.weightKg)) {
          agg.bestSet = { weightKg: round1(weight), reps: r };
        }
      }
      index.set(key, agg);
    }
  }
  return index;
}

function finalizeSessions(agg) {
  const sessions = [...agg.sessionMap.values()].sort((a, b) => a.date.localeCompare(b.date));
  const seenBestE1rm = [];
  let best = 0;
  for (const s of sessions) {
    if (s.e1rmKg > best) {
      best = s.e1rmKg;
      s.isPr = true;
    } else {
      s.isPr = false;
    }
    seenBestE1rm.push(best);
  }
  return { sessions, e1rmBestSeries: seenBestE1rm };
}

function trendFor(sessions, field) {
  const points = sessions
    .filter((s) => s[field] > 0)
    .map((s) => ({ x: timeX(s.date + 'T00:00:00Z'), y: s[field] }));
  if (points.length < 3) return null;
  const reg = linearRegression(points);
  return {
    slopePerWeek: round1(reg.slope * 7),
    r2: Math.round(reg.r2 * 1000) / 1000,
    n: points.length,
  };
}

function detectPlateau(sessions) {
  const recent = sessions.filter((s) => s.e1rmKg > 0).slice(-PLATEAU_WINDOW);
  if (recent.length < PLATEAU_WINDOW) return false;
  const points = recent.map((s) => ({ x: timeX(s.date + 'T00:00:00Z'), y: s.e1rmKg }));
  const reg = linearRegression(points);
  const slopePerWeek = reg.slope * 7;
  return slopePerWeek <= 0 && reg.r2 > 0.3;
}

export function exerciseList(workouts) {
  const index = buildIndex(workouts);
  const out = [];
  for (const agg of index.values()) {
    const { sessions } = finalizeSessions(agg);
    const totalSets = sessions.reduce((s, x) => s + x.sets, 0);
    const totalReps = sessions.reduce((s, x) => s + x.reps, 0);
    const totalVolume = sessions.reduce((s, x) => s + x.volumeKg, 0);
    const FREQ_WINDOW_DAYS = 183;
    const nowT = Date.now();
    const recentSessions = sessions.filter((s) => nowT - new Date(s.date + 'T00:00:00Z').getTime() <= FREQ_WINDOW_DAYS * 86_400_000);
    const freqSpanDays = recentSessions.length
      ? Math.min(
          FREQ_WINDOW_DAYS,
          Math.max(7, (nowT - new Date(recentSessions[0].date + 'T00:00:00Z').getTime()) / 86_400_000),
        )
      : FREQ_WINDOW_DAYS;
    const trend = trendFor(sessions, 'e1rmKg');
    const rpeVals = sessions.filter((s) => s.avgRpe != null).map((s) => s.avgRpe);
    out.push({
      key: agg.key,
      title: agg.title,
      templateId: agg.templateId,
      sessions: sessions.length,
      sets: totalSets,
      reps: totalReps,
      volumeKg: Math.round(totalVolume),
      setsPerSession: sessions.length ? Math.round((totalSets / sessions.length) * 10) / 10 : 0,
      frequencyPerWeek: round1(recentSessions.length / (freqSpanDays / 7)),
      avgRpe: rpeVals.length ? round1(rpeVals.reduce((s, r) => s + r, 0) / rpeVals.length) : null,
      bestWeightKg: round1(agg.bestWeightKg),
      bestReps: agg.bestReps,
      bestE1rmKg: round1(agg.bestE1rmKg),
      bestSet: agg.bestSet,
      firstDone: agg.firstDone,
      lastDone: agg.lastDone,
      prCount: sessions.filter((s) => s.isPr).length,
      trendSlopeKgPerWeek: trend ? trend.slopePerWeek : null,
      trendR2: trend ? trend.r2 : null,
      plateaued: detectPlateau(sessions),
    });
  }
  return out.sort((a, b) => b.volumeKg - a.volumeKg);
}

export function exerciseDetail(workouts, key) {
  const index = buildIndex(workouts);
  const agg = index.get(key);
  if (!agg) return null;
  const { sessions } = finalizeSessions(agg);
  const trend = trendFor(sessions, 'e1rmKg');
  const last = sessions[sessions.length - 1];
  const projection = trend
    ? PROJECTION_WEEKS.map((weeks) => {
        const projected = last && last.e1rmKg > 0 ? last.e1rmKg + trend.slopePerWeek * weeks : null;
        return { weeks, e1rmKg: projected == null ? null : round1(projected) };
      })
    : null;
  const bestSet = agg.bestSet;
  const recommendation = bestSet
    ? bestSet.reps >= 12
      ? `Top set reached ${bestSet.reps} reps at ${bestSet.weightKg} kg — add ~2.5 kg next session (double progression).`
      : `Working toward 12 reps at ${bestSet.weightKg} kg (currently ${bestSet.reps}); add weight once you reach it.`
    : 'Log weighted sets to unlock progression tracking.';
  return {
    key: agg.key,
    title: agg.title,
    templateId: agg.templateId,
    sessions,
    prs: agg.prs.slice(-12).reverse(),
    e1rmSeries: sessions.filter((s) => s.e1rmKg > 0).map((s) => ({ date: s.date, e1rmKg: s.e1rmKg })),
    weightSeries: sessions.filter((s) => s.topSet).map((s) => ({ date: s.date, weightKg: s.topSet.weightKg })),
    repsSeries: sessions.filter((s) => s.topReps > 0).map((s) => ({ date: s.date, reps: s.topReps })),
    trend: trend ? { slopeKgPerWeek: trend.slopePerWeek, r2: trend.r2, n: trend.n } : null,
    projection,
    bestWeightKg: round1(agg.bestWeightKg),
    bestE1rmKg: round1(agg.bestE1rmKg),
    bestSet,
    plateaued: detectPlateau(sessions),
    recommendation,
  };
}

export function recentRecords(workouts, limit = 8) {
  const index = buildIndex(workouts);
  const out = [];
  for (const agg of index.values()) {
    for (const pr of agg.prs) out.push({ exercise: agg.title, ...pr });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
}
