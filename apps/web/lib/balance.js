import { dayKey, daysBetween, round1, todayKey, weekdayIndex, weekdayName, addDays } from './util.js';
import { LOWER_MUSCLES, MUSCLE_LABELS, PULL_MUSCLES, PUSH_MUSCLES, UPPER_MUSCLES, landmarksFor, muscleRegion } from './taxonomy.js';
import { exerciseList } from './exercises.js';
import { analyzeLoad } from './progress.js';

const BALANCE_WINDOW_DAYS = 28;
const RECENT_DAYS = 7;
const GAP_THRESHOLD_DAYS = 10;
const MAX_FOCUS_MUSCLES = 4;
const REST_MUSCLE_DAYS = 2;
const COMPOUND_MUSCLES = new Set(['chest', 'upper_back', 'lats', 'quadriceps', 'hamstrings', 'glutes', 'shoulders']);

/** @param {import('../types.js').TrainingContext} ctx */
export function muscleAttributionForWorkout(ctx, workout) {
  return ctx.muscleAttribution(workout);
}

/** @param {import('../types.js').TrainingContext} ctx */
export function sessionMuscleProfile(ctx, workout) {
  const map = muscleAttributionForWorkout(ctx, workout);
  let upper = 0;
  let lower = 0;
  let push = 0;
  let pull = 0;
  let core = 0;
  for (const [muscle, sets] of map.entries()) {
    if (UPPER_MUSCLES.has(muscle)) upper += sets;
    if (LOWER_MUSCLES.has(muscle)) lower += sets;
    if (PUSH_MUSCLES.has(muscle)) push += sets;
    if (PULL_MUSCLES.has(muscle)) pull += sets;
    if (muscle === 'abdominals' || muscle === 'lower_back') core += sets;
  }
  return { map, upper, lower, push, pull, core, total: upper + lower + core };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function classifySession(ctx, workout) {
  const profile = sessionMuscleProfile(ctx, workout);
  const totals = ctx.totals(workout);
  if (profile.total <= 0) {
    return { type: totals.cardioMinutes > 0 ? 'cardio' : 'other', profile, confidence: 1 };
  }
  const limbTotal = profile.upper + profile.lower;
  if (limbTotal <= 0) return { type: 'core', profile, confidence: 1 };
  const lowerShare = profile.lower / limbTotal;
  const upperShare = profile.upper / limbTotal;
  const pushShare = profile.push / Math.max(1, profile.push + profile.pull);
  if (lowerShare >= 0.75) return { type: 'legs', profile, confidence: Math.min(1, lowerShare) };
  if (upperShare >= 0.8) {
    if (pushShare >= 0.65) return { type: 'push', profile, confidence: pushShare };
    if (pushShare <= 0.35) return { type: 'pull', profile, confidence: 1 - pushShare };
    return { type: 'upper', profile, confidence: 1 - Math.abs(0.5 - pushShare) };
  }
  if (lowerShare >= 0.25) return { type: 'full', profile, confidence: 1 - Math.abs(0.5 - lowerShare) };
  return { type: 'mixed', profile, confidence: 0.5 };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function detectSplit(ctx, { sessions = 16 } = {}) {
  const recent = ctx.workouts.slice(0, sessions);
  if (recent.length < 6) {
    return { split: 'insufficient', label: 'Not enough sessions yet', confidence: 0, rotation: [], days: [], byWeekday: {} };
  }
  const counts = {};
  const days = recent.map((workout) => {
    const classification = classifySession(ctx, workout);
    counts[classification.type] = (counts[classification.type] ?? 0) + 1;
    return {
      workoutId: workout.id,
      date: dayKey(workout.start_time),
      weekday: weekdayName(workout.start_time),
      type: classification.type,
      title: workout.title ?? null,
      topMuscles: [...classification.profile.map.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([muscle, sets]) => ({ muscle, effectiveSets: round1(sets) })),
    };
  });
  const total = recent.length;
  const push = counts.push ?? 0;
  const pull = counts.pull ?? 0;
  const legs = counts.legs ?? 0;
  const upper = counts.upper ?? 0;
  const full = counts.full ?? 0;
  const cardio = counts.cardio ?? 0;
  let split = 'mixed';
  let matched = 0;
  if (push >= 2 && pull >= 2 && legs >= 2) {
    split = 'push_pull_legs';
    matched = push + pull + legs + cardio;
  } else if (upper >= 2 && legs >= 2) {
    split = 'upper_lower';
    matched = upper + legs + cardio;
  } else if (full >= Math.ceil(total * 0.5)) {
    split = 'full_body';
    matched = full + cardio;
  } else if ([push, pull, legs, upper].filter((count) => count >= 2).length >= 3) {
    split = 'body_part';
    matched = total - cardio;
  } else {
    split = 'mixed';
    matched = Math.max(...Object.values(counts));
  }
  const labels = {
    push_pull_legs: 'Push / Pull / Legs',
    upper_lower: 'Upper / Lower',
    full_body: 'Full body',
    body_part: 'Body-part split',
    mixed: 'Mixed training',
    insufficient: 'Not enough sessions yet',
  };
  const byWeekday = {};
  for (const day of days) {
    const index = weekdayIndex(day.date);
    const bucket = byWeekday[index] ?? { types: {}, counts: {} };
    bucket.types[day.type] = (bucket.types[day.type] ?? 0) + 1;
    bucket.counts[day.type] = (bucket.counts[day.type] ?? 0) + 1;
    byWeekday[index] = bucket;
  }
  const normalizedWeekday = {};
  for (const [index, bucket] of Object.entries(byWeekday)) {
    const [type, count] = Object.entries(bucket.types).sort((a, b) => b[1] - a[1])[0] ?? [];
    if (!type) continue;
    normalizedWeekday[index] = { type, count, share: round1(count / Object.values(bucket.types).reduce((total, value) => total + value, 0)) };
  }
  return {
    split,
    label: labels[split] ?? split,
    confidence: total ? round1(Math.min(1, matched / total)) : 0,
    rotation: Object.entries(counts)
      .map(([type, count]) => ({ type, sessions: count, share: round1(count / total) }))
      .sort((a, b) => b.sessions - a.sessions),
    days: days.slice(0, 10),
    byWeekday: normalizedWeekday,
    sessionsAnalyzed: total,
  };
}

function statusFor(weeklySets, daysSince, landmark) {
  if (!landmark) return { code: 'no-landmark', label: 'No landmarks defined' };
  if (weeklySets > landmark.mrv) return { code: 'excessive', label: 'Above maximum recoverable volume' };
  if (weeklySets >= landmark.mav) return { code: 'high', label: 'High — productive but near the ceiling' };
  if (weeklySets >= landmark.mev) return { code: 'optimal', label: 'In the productive range' };
  if (weeklySets > 0) return { code: 'below_mev', label: 'Below minimum effective volume' };
  return daysSince == null
    ? { code: 'untrained', label: 'Never trained' }
    : { code: 'neglected', label: 'No sets in the window' };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function muscleBalance(ctx, { days = BALANCE_WINDOW_DAYS, endDay = todayKey() } = {}) {
  const numericDays = Number(days);
  days = Number.isFinite(numericDays) ? Math.min(3650, Math.max(1, Math.round(numericDays))) : BALANCE_WINDOW_DAYS;
  endDay = dayKey(endDay) ?? todayKey();
  const weekCount = Math.max(1, Math.ceil(days / 7));
  const startDay = addDays(endDay, -(days - 1));
  const recentStart = addDays(endDay, -(RECENT_DAYS - 1));
  const window = { startDay, endDay };
  const last7 = new Map();
  const prev7 = new Map();
  const totals28 = new Map();
  const sets28 = new Map();
  const lastTrained = new Map();
  const weeklyMap = new Map();
  const seriesWeeks = Array.from({ length: 8 }, (_, index) => {
    const weekEnd = addDays(endDay, -(7 - index) * 7);
    return { weekStart: addDays(weekEnd, -6), weekEnd, values: new Map() };
  });
  const seriesStart = seriesWeeks[0].weekStart;

  for (const workout of ctx.workouts) {
    const day = dayKey(workout.start_time);
    if (!day || day > endDay) continue;
    const seriesIndex = day >= seriesStart ? Math.floor(daysBetween(seriesStart, day) / 7) : -1;
    const attribution = muscleAttributionForWorkout(ctx, workout);
    for (const [muscle, sets] of attribution.entries()) {
      if (!lastTrained.has(muscle) || day > lastTrained.get(muscle)) lastTrained.set(muscle, day);
      if (seriesIndex >= 0 && seriesIndex < seriesWeeks.length) {
        const values = seriesWeeks[seriesIndex].values;
        values.set(muscle, (values.get(muscle) ?? 0) + sets);
      }
      if (day >= startDay && day <= endDay) {
        totals28.set(muscle, (totals28.get(muscle) ?? 0) + sets);
        sets28.set(muscle, (sets28.get(muscle) ?? 0) + 1);
        const weekIndex = Math.min(weekCount - 1, Math.floor(daysBetween(startDay, day) / 7));
        const bucket = weeklyMap.get(muscle) ?? Array(weekCount).fill(0);
        bucket[weekIndex] += sets;
        weeklyMap.set(muscle, bucket);
      }
      if (day >= recentStart && day <= endDay) last7.set(muscle, (last7.get(muscle) ?? 0) + sets);
      else if (day >= addDays(recentStart, -7) && day < recentStart) prev7.set(muscle, (prev7.get(muscle) ?? 0) + sets);
    }
  }

  const muscles = [];
  const allMuscles = new Set([...totals28.keys(), ...lastTrained.keys(), ...Object.keys(MUSCLE_LABELS).filter((muscle) => landmarksFor(muscle))]);
  for (const muscle of allMuscles) {
    if (muscle === 'other') continue;
    const total = totals28.get(muscle) ?? 0;
    const weeklySets = round1(total / (days / 7));
    const landmark = landmarksFor(muscle);
    const last = lastTrained.get(muscle) ?? null;
    const daysSince = last ? daysBetween(last, endDay) : null;
    const series = weeklyMap.get(muscle) ?? Array(weekCount).fill(0);
    const trendPerWeek = series.length > 1 ? round1((series[series.length - 1] - series[0]) / (series.length - 1)) : 0;
    muscles.push({
      muscle,
      label: MUSCLE_LABELS[muscle] ?? muscle,
      region: muscleRegion(muscle),
      effectiveSets: round1(total),
      weeklySets,
      last7: round1(last7.get(muscle) ?? 0),
      prev7: round1(prev7.get(muscle) ?? 0),
      weeklySeries: series.map((value) => round1(value)),
      trendPerWeek,
      sessions: sets28.get(muscle) ?? 0,
      lastTrained: last,
      daysSince,
      landmark,
      status: statusFor(weeklySets, daysSince, landmark),
    });
  }
  muscles.sort((a, b) => b.weeklySets - a.weeklySets);

  const sumWhere = (predicate) => round1(muscles.filter((entry) => predicate(entry.muscle)).reduce((total, entry) => total + entry.weeklySets, 0));
  const pushSets = sumWhere((muscle) => PUSH_MUSCLES.has(muscle));
  const pullSets = sumWhere((muscle) => PULL_MUSCLES.has(muscle));
  const upperSets = sumWhere((muscle) => UPPER_MUSCLES.has(muscle));
  const lowerSets = sumWhere((muscle) => LOWER_MUSCLES.has(muscle));

  return {
    windowDays: days,
    weeklyBucketCount: weekCount,
    startDay,
    endDay,
    muscles,
    totals: {
      weeklySets: round1(muscles.reduce((total, entry) => total + entry.weeklySets, 0)),
      effectiveSets: round1(muscles.reduce((total, entry) => total + entry.effectiveSets, 0)),
      trackedMuscles: muscles.length,
      untrainedMuscles: muscles.filter((entry) => entry.status.code === 'untrained' || entry.status.code === 'neglected').length,
      belowMev: muscles.filter((entry) => entry.status.code === 'below_mev').length,
      aboveMrv: muscles.filter((entry) => entry.status.code === 'excessive').length,
    },
    balance: {
      pushWeeklySets: pushSets,
      pullWeeklySets: pullSets,
      upperWeeklySets: upperSets,
      lowerWeeklySets: lowerSets,
      pushPullRatio: pullSets > 0 ? round1(pushSets / pullSets) : null,
      upperLowerRatio: lowerSets > 0 ? round1(upperSets / lowerSets) : null,
    },
    taxonomy: { fromHevy: ctx.taxonomy.coverage.fromHevy, inferred: ctx.taxonomy.coverage.inferred },
    series: Object.fromEntries(
      [...allMuscles].filter((muscle) => muscle !== 'other').map((muscle) => [
        muscle,
        seriesWeeks.map((week) => ({
          weekStart: week.weekStart,
          weekEnd: week.weekEnd,
          effectiveSets: round1(week.values.get(muscle) ?? 0),
        })),
      ]),
    ),
  };
}

function gapsFromBalance(balance, thresholdDays) {
  const gaps = [];
  for (const entry of balance.muscles) {
    const stale = entry.daysSince == null ? true : entry.daysSince >= thresholdDays;
    if (!stale) continue;
    gaps.push({
      muscle: entry.muscle,
      label: entry.label,
      region: entry.region,
      daysSince: entry.daysSince,
      lastTrained: entry.lastTrained,
      weeklySets: entry.weeklySets,
      status: entry.status,
      reason:
        entry.daysSince == null
          ? 'Never trained — no sets logged in this account'
          : `Last trained ${entry.daysSince} days ago`,
    });
  }
  return gaps.sort((a, b) => (b.daysSince ?? 9999) - (a.daysSince ?? 9999));
}

/** @param {import('../types.js').TrainingContext} ctx */
export function trainingGaps(ctx, { thresholdDays = GAP_THRESHOLD_DAYS, endDay = todayKey(), balance = null } = {}) {
  return gapsFromBalance(balance ?? muscleBalance(ctx, { endDay }), thresholdDays);
}

const TYPE_MUSCLES = {
  push: [...PUSH_MUSCLES],
  pull: [...PULL_MUSCLES],
  legs: [...LOWER_MUSCLES],
  lower: [...LOWER_MUSCLES],
  upper: [...UPPER_MUSCLES],
  full: [...UPPER_MUSCLES, ...LOWER_MUSCLES],
};

function priorityFor(entry) {
  const daysSince = entry.daysSince == null ? 7 : entry.daysSince;
  const recovery = Math.min(1.5, daysSince / (REST_MUSCLE_DAYS + 1));
  const landmark = entry.landmark;
  const deficit = landmark ? Math.max(0, (landmark.mev - entry.weeklySets) / Math.max(1, landmark.mev)) : 0;
  const overload = landmark && entry.weeklySets > landmark.mav ? 0.25 : 1;
  return round1(((0.55 * recovery) + (0.45 * deficit)) * overload);
}

function nextSplitType(split) {
  const rotations = {
    push_pull_legs: ['push', 'pull', 'legs'],
    upper_lower: ['upper', 'legs'],
    full_body: ['full'],
  };
  const rotation = rotations[split.split];
  if (!rotation) return null;
  const latest = split.days.map((day) => day.type).find((type) => rotation.includes(type));
  if (!latest) return rotation[0];
  return rotation[(rotation.indexOf(latest) + 1) % rotation.length];
}

/** @param {import('../types.js').TrainingContext} ctx */
export function recommendToday(ctx, {
  endDay = todayKey(),
  limit = 6,
  forceType = null,
  balance: providedBalance = null,
  split: providedSplit = null,
  repertoire: providedRepertoire = null,
} = {}) {
  endDay = dayKey(endDay) ?? todayKey();
  limit = Math.min(20, Math.max(1, Math.round(Number(limit) || 6)));
  const balance = providedBalance ?? muscleBalance(ctx, { endDay });
  const split = providedSplit ?? detectSplit(ctx);
  const todayIndex = weekdayIndex(endDay);
  const weekdayPlan = split.byWeekday[todayIndex] ?? null;
  const historicalType = weekdayPlan && weekdayPlan.count >= 2 && weekdayPlan.share >= 0.5 ? weekdayPlan.type : null;
  const inferredType = !forceType && !historicalType ? nextSplitType(split) : null;
  const targetType = forceType ?? historicalType ?? inferredType;
  const repertoire = providedRepertoire ?? exerciseList(ctx);
  const allowed = targetType ? new Set(TYPE_MUSCLES[targetType] ?? []) : null;
  const repertoireByMuscle = new Map();
  for (const entry of repertoire) {
    const list = repertoireByMuscle.get(entry.primaryMuscle) ?? [];
    list.push(entry);
    repertoireByMuscle.set(entry.primaryMuscle, list);
  }

  const scored = balance.muscles
    .filter((entry) => !allowed || allowed.has(entry.muscle))
    .filter((entry) => entry.landmark && entry.muscle !== 'cardio' && entry.muscle !== 'full_body')
    .filter((entry) => entry.status.code !== 'excessive')
    .filter((entry) => forceType || entry.daysSince == null || entry.daysSince >= REST_MUSCLE_DAYS)
    .filter((entry) => repertoireByMuscle.has(entry.muscle))
    .map((entry) => ({
      ...entry,
      priority: round1(priorityFor(entry) * (COMPOUND_MUSCLES.has(entry.muscle) ? 1.15 : 1)),
    }))
    .filter((entry) => entry.priority > 0)
    .sort((a, b) => b.priority - a.priority);

  const focus = [];
  const usedRegions = { upper: 0, lower: 0, core: 0 };
  for (const candidate of scored) {
    if (focus.length >= MAX_FOCUS_MUSCLES) break;
    const region = candidate.region;
    if (region === 'upper' && usedRegions.upper >= 2 && !allowed) continue;
    if (region === 'lower' && usedRegions.lower >= 2 && !allowed) continue;
    focus.push(candidate);
    usedRegions[region] = (usedRegions[region] ?? 0) + 1;
  }
  if (focus.length && !focus.some((entry) => COMPOUND_MUSCLES.has(entry.muscle))) {
    const compound = scored.find((entry) => COMPOUND_MUSCLES.has(entry.muscle) && !focus.includes(entry));
    if (compound) focus[focus.length - 1] = compound;
  }

  const exercises = [];
  for (const muscle of focus) {
    const matches = repertoire
      .filter((entry) => entry.primaryMuscle === muscle.muscle)
      .map((entry) => {
        const recencyPenalty = entry.daysSince != null && entry.daysSince <= 1 ? 0.6 : 1;
        const progressBonus = entry.trendSlopeKgPerWeek > 0 ? 1.15 : 1;
        const stallPenalty = entry.plateaued ? 0.75 : 1;
        const experience = Math.min(1.5, 0.5 + entry.sessions * 0.1);
        return { entry, score: round1(experience * recencyPenalty * progressBonus * stallPenalty) };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);
    for (const match of matches) {
      exercises.push({
        key: match.entry.key,
        title: match.entry.title,
        muscle: muscle.muscle,
        muscleLabel: muscle.label,
        lastDone: match.entry.lastDone,
        daysSince: match.entry.daysSince,
        bestWeightKg: match.entry.bestWeightKg,
        lastTopSet: match.entry.lastSession?.topSet ?? null,
        target: match.entry.nextTarget,
        warmupIncluded: true,
        stalled: match.entry.stalled,
        status: match.entry.progression.status,
        reason: match.entry.stalled
          ? 'Stalled recently — rotate the variation or drop the load and rebuild'
          : match.entry.daysSince == null
            ? 'Not trained yet in your log'
            : `Last trained ${match.entry.daysSince} days ago`,
      });
    }
  }

  const rationale = [];
  if (historicalType) rationale.push(`${weekdayName(endDay)} is usually your ${historicalType} day (${weekdayPlan.count} of ${split.sessionsAnalyzed} recent sessions).`);
  else if (inferredType) rationale.push(`Next in your recent ${split.label} rotation: ${inferredType}, adjusted for recovery and volume deficit.`);
  else rationale.push(`No consistent ${weekdayName(endDay)} pattern — prioritising by recovery and volume deficit.`);
  for (const entry of focus.slice(0, 3)) {
    rationale.push(
      `${entry.label}: ${entry.daysSince == null ? 'never trained' : `${entry.daysSince}d since last session`}, ${entry.weeklySets} sets/wk vs MEV ${entry.landmark?.mev ?? '—'}.`,
    );
  }
  const excessive = balance.muscles.filter((entry) => entry.status.code === 'excessive');
  if (excessive.length) rationale.push(`Already above MRV: ${excessive.map((entry) => entry.label).join(', ')} — leave these out.`);

  const load = analyzeLoad(ctx, { endDay });
  const recentlyTrained = balance.muscles.filter((entry) => entry.daysSince != null && entry.daysSince < REST_MUSCLE_DAYS);
  /** @type {string | null} */
  let restAdvice = null;
  if (load.acwr != null && load.acwr > 1.3) {
    restAdvice = 'Acute:chronic workload is above 1.3 — keep today light or make it a mobility/cardio day.';
  } else if (focus.length === 0 && ctx.workouts.length === 0) {
    restAdvice = 'No training history is available yet — log a session or take a recovery day.';
  } else if (focus.length === 0 && recentlyTrained.length) {
    restAdvice = `${recentlyTrained.slice(0, 3).map((entry) => entry.label).join(', ')} trained within the last 48 hours — rest or choose mobility/cardio.`;
  } else if (focus.length === 0 && excessive.length) {
    restAdvice = 'Eligible muscles are above their volume ceiling — take a rest day or choose low-intensity cardio.';
  } else if (focus.length === 0) {
    restAdvice = 'No recovered muscle has a matching exercise and volume landmark — log more exercise variations or take a rest day.';
  } else if (forceType && focus.some((entry) => entry.daysSince != null && entry.daysSince < REST_MUSCLE_DAYS)) {
    restAdvice = 'Some selected muscles were trained within 48 hours — keep the session light.';
  }
  const inferredSessionType = focus.length
    ? focus.every((entry) => entry.region === 'upper')
      ? 'upper'
      : focus.every((entry) => entry.region === 'lower')
        ? 'lower'
        : 'full'
    : 'rest';
  const suggestedSessionType = focus.length === 0 && !forceType ? 'rest' : targetType ?? inferredSessionType;

  return {
    date: endDay,
    weekday: weekdayName(endDay),
    split: { split: split.split, label: split.label, confidence: split.confidence },
    suggestedSessionType,
    isRestDay: suggestedSessionType === 'rest',
    focus: focus.map((entry) => ({
      muscle: entry.muscle,
      label: entry.label,
      region: entry.region,
      priority: entry.priority,
      weeklySets: entry.weeklySets,
      daysSince: entry.daysSince,
      status: entry.status,
      landmark: entry.landmark,
      weeklySeries: entry.weeklySeries,
    })),
    exercises: exercises.slice(0, limit * 2),
    rationale,
    restAdvice,
    gaps: gapsFromBalance(balance, GAP_THRESHOLD_DAYS).slice(0, 6),
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function volumeLandmarkReport(ctx, { endDay = todayKey(), days = BALANCE_WINDOW_DAYS, balance: providedBalance = null } = {}) {
  const balance = providedBalance ?? muscleBalance(ctx, { endDay, days });
  return {
    windowDays: balance.windowDays,
    muscles: balance.muscles
      .filter((entry) => entry.landmark)
      .map((entry) => ({
        muscle: entry.muscle,
        label: entry.label,
        weeklySets: entry.weeklySets,
        mev: entry.landmark.mev,
        mav: entry.landmark.mav,
        mrv: entry.landmark.mrv,
        pctOfMev: round1((entry.weeklySets / entry.landmark.mev) * 100),
        status: entry.status,
        gapToMev: round1(Math.max(0, entry.landmark.mev - entry.weeklySets)),
      })),
    note: 'MEV/MAV/MRV are configurable defaults inspired by common volume-landmark frameworks, not individual prescriptions.',
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function antagonistReport(ctx, { endDay = todayKey(), days = BALANCE_WINDOW_DAYS, balance: providedBalance = null } = {}) {
  const report = relativeRatios(ctx, endDay, days, providedBalance);
  return report;
}

function relativeRatios(ctx, endDay, days, providedBalance = null) {
  const balance = providedBalance ?? muscleBalance(ctx, { endDay, days });
  const push = balance.balance.pushWeeklySets;
  const pull = balance.balance.pullWeeklySets;
  const upper = balance.balance.upperWeeklySets;
  const lower = balance.balance.lowerWeeklySets;
  const quads = balance.muscles.find((entry) => entry.muscle === 'quadriceps')?.weeklySets ?? 0;
  const hams = balance.muscles.find((entry) => entry.muscle === 'hamstrings')?.weeklySets ?? 0;
  const flags = [];
  if (pull > 0 && push / pull > 1.4) flags.push({ kind: 'push_pull', detail: `Push volume is ${round1(push / pull)}x pull volume — add horizontal or vertical pulling.` });
  if (push > 0 && pull / push > 1.6) flags.push({ kind: 'pull_push', detail: `Pull volume is ${round1(pull / push)}x push volume — add pressing volume.` });
  if (hams > 0 && quads / hams > 2) flags.push({ kind: 'quad_ham', detail: `Quadriceps volume is ${round1(quads / hams)}x hamstring volume — add a hip hinge or leg curl.` });
  if (lower > 0 && upper / lower > 2.5) flags.push({ kind: 'upper_lower', detail: 'Upper volume is more than 2.5x lower volume.' });
  return {
    pushWeeklySets: push,
    pullWeeklySets: pull,
    upperWeeklySets: upper,
    lowerWeeklySets: lower,
    quadWeeklySets: quads,
    hamWeeklySets: hams,
    pushPullRatio: pull > 0 ? round1(push / pull) : null,
    upperLowerRatio: lower > 0 ? round1(upper / lower) : null,
    quadHamRatio: hams > 0 ? round1(quads / hams) : null,
    flags,
  };
}
