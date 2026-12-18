import { dayKey, daysBetween, round1, round2, round3, todayKey, addDays, average, standardDeviation, sum } from './util.js';
import { estimate1rm, estimate1rmBand, estimate1rmRpe } from './strength.js';
import { exerciseTotalsByKey } from './context.js';

export { estimate1rm, estimate1rmRpe, estimate1rmBand };

export const KCAL_PER_KG_BODYWEIGHT = 7700;
export const PROJECTION_WEEKS = [4, 8, 12];
const MIN_WEIGHT_POINTS = 4;
const NEXT_MILESTONE_KG = 5;
const ROLLING_WINDOW_DAYS = 28;

export function linearRegression(points) {
  const n = points.length;
  if (n < 2) return { slope: 0, intercept: n === 1 ? points[0].y : 0, r2: 0, n };
  const meanX = points.reduce((total, point) => total + point.x, 0) / n;
  const meanY = points.reduce((total, point) => total + point.y, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const point of points) {
    sxy += (point.x - meanX) * (point.y - meanY);
    sxx += (point.x - meanX) ** 2;
    syy += (point.y - meanY) ** 2;
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  const intercept = meanY - slope * meanX;
  const r2 = sxx === 0 || syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
  return { slope, intercept, r2, n };
}

function xDaysAgo(day) {
  return -Math.abs(daysBetween(day, todayKey()));
}

function numericFields(measurements) {
  const fields = new Set();
  const today = todayKey();
  for (const measurement of measurements ?? []) {
    const day = dayKey(measurement?.date);
    if (!day || day > today) continue;
    for (const [key, value] of Object.entries(measurement ?? {})) {
      if (key !== 'date' && key !== 'id' && typeof value === 'number' && Number.isFinite(value)) fields.add(key);
    }
  }
  return [...fields];
}

function fieldSeries(measurements, field) {
  const today = todayKey();
  const byDay = new Map();
  for (const entry of measurements ?? []) {
    const day = dayKey(entry?.date);
    const value = entry?.[field];
    if (!day || day > today || typeof value !== 'number' || !Number.isFinite(value)) continue;
    byDay.set(day, value);
  }
  return [...byDay.entries()]
    .map(([day, value]) => ({ day, value }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

export function analyzeMeasurementField(measurements, field) {
  const series = fieldSeries(measurements, field);
  if (series.length < 2) {
    return {
      field,
      samples: series.length,
      latest: series.length ? round2(series[series.length - 1].value) : null,
      change: null,
      changePct: null,
      slopePerWeek: null,
      r2: null,
      series: series.map((entry) => ({ date: entry.day, value: round2(entry.value) })),
    };
  }
  const reg = linearRegression(series.map((entry) => ({ x: xDaysAgo(entry.day), y: entry.value })));
  const first = series[0];
  const last = series[series.length - 1];
  return {
    field,
    samples: series.length,
    latest: round2(last.value),
    first: round2(first.value),
    change: round2(last.value - first.value),
    changePct: first.value === 0 ? null : round1(((last.value - first.value) / Math.abs(first.value)) * 100),
    spanDays: daysBetween(first.day, last.day),
    slopePerWeek: round3(reg.slope * 7),
    r2: round3(reg.r2),
    series: series.map((entry) => ({ date: entry.day, value: round2(entry.value) })),
  };
}

export function analyzeMeasurements(measurements) {
  const today = todayKey();
  const latest = [...(measurements ?? [])]
    .filter((entry) => {
      const day = dayKey(entry?.date);
      return day && day <= today;
    })
    .sort((a, b) => String(dayKey(b.date)).localeCompare(String(dayKey(a.date))))[0] ?? null;
  if (!latest) return { fields: [], latest: null, labels: [] };
  const fields = numericFields(measurements)
    .map((field) => analyzeMeasurementField(measurements, field))
    .sort((a, b) => (b.samples ?? 0) - (a.samples ?? 0));
  return {
    latest,
    fields,
    labels: fields.map((entry) => entry.field),
  };
}

export function rollingWeightTrend(measurements, windowDays = ROLLING_WINDOW_DAYS) {
  const numericWindow = Number(windowDays);
  const safeWindow = Number.isFinite(numericWindow) ? Math.max(1, Math.round(numericWindow)) : ROLLING_WINDOW_DAYS;
  const cutoff = addDays(todayKey(), -(safeWindow - 1));
  const series = fieldSeries(measurements, 'weight_kg').filter((entry) => entry.day >= cutoff);
  if (series.length < 2) return null;
  const reg = linearRegression(series.map((entry) => ({ x: xDaysAgo(entry.day), y: entry.value })));
  return {
    windowDays: safeWindow,
    samples: series.length,
    kgPerWeek: round2(reg.slope * 7),
    r2: round3(reg.r2),
    firstKg: round1(series[0].value),
    lastKg: round1(series[series.length - 1].value),
  };
}

export function analyzeWeight(measurements) {
  const series = fieldSeries(measurements, 'weight_kg').map((entry) => ({ date: entry.day, weightKg: entry.value }));
  if (series.length < 2) {
    return {
      entries: series.length,
      series: series.map((entry) => ({ ...entry, weightKg: round1(entry.weightKg) })),
      trend: null,
      projection: null,
      calorieDeltaPerDay: null,
      rolling: null,
    };
  }
  const points = series.map((entry) => ({ x: xDaysAgo(entry.date), y: entry.weightKg }));
  const reg = linearRegression(points);
  const slopeKgPerWeek = reg.slope * 7;
  const first = series[0];
  const last = series[series.length - 1];
  const spanDays = Math.max(1, daysBetween(first.date, last.date));
  const changeKg = last.weightKg - first.weightKg;
  const calorieDeltaPerDay = (changeKg / spanDays) * KCAL_PER_KG_BODYWEIGHT;
  const classification = calorieDeltaPerDay <= -100 ? 'deficit' : calorieDeltaPerDay >= 100 ? 'surplus' : 'maintenance';
  const projection = PROJECTION_WEEKS.map((weeks) => ({
    weeks,
    weightKg: round1(reg.intercept + reg.slope * weeks * 7),
  }));
  return {
    entries: series.length,
    series: series.map((entry) => ({ date: entry.date, weightKg: round1(entry.weightKg) })),
    trend: {
      slopeKgPerWeek: round2(slopeKgPerWeek),
      rollingSlopeKgPerWeek: rollingWeightTrend(measurements)?.kgPerWeek ?? null,
      r2: round3(reg.r2),
      changeKg: round2(changeKg),
      spanDays: Math.round(spanDays),
    },
    calorieDeltaPerDay: Math.round(calorieDeltaPerDay),
    classification,
    projection,
    rolling: rollingWeightTrend(measurements),
  };
}

export function analyzeComposition(measurements, { heightCm = null, targetWeightKg = null } = {}) {
  const weight = fieldSeries(measurements, 'weight_kg');
  const fat = fieldSeries(measurements, 'fat_percent');
  const fatByDay = new Map(fat.map((entry) => [entry.day, entry.value]));
  const pairs = weight
    .filter((entry) => fatByDay.has(entry.day) && entry.value > 0 && fatByDay.get(entry.day) > 0)
    .map((entry) => ({ day: entry.day, weightKg: entry.value, fatPercent: fatByDay.get(entry.day) }));
  const latestWeightEntry = weight[weight.length - 1] ?? null;
  const latestFatEntry = fat[fat.length - 1] ?? null;
  const latestPair = pairs[pairs.length - 1] ?? null;
  const firstPair = pairs[0] ?? null;
  const leanMassKg = latestPair ? round1(latestPair.weightKg * (1 - latestPair.fatPercent / 100)) : null;
  const firstLeanMassKg = firstPair ? round1(firstPair.weightKg * (1 - firstPair.fatPercent / 100)) : null;
  const numericHeight = Number(heightCm);
  const heightMeters = Number.isFinite(numericHeight) && numericHeight > 0 ? numericHeight / 100 : null;
  const ffmi = leanMassKg != null && heightMeters ? round1(leanMassKg / heightMeters ** 2) : null;
  const ffmiNormalized = ffmi != null && heightMeters ? round1(ffmi + 6.1 * (1.8 - heightMeters)) : null;
  const latestWeight = latestWeightEntry?.value ?? null;
  return {
    latestWeightKg: latestWeight == null ? null : round1(latestWeight),
    latestFatPercent: latestFatEntry ? round1(latestFatEntry.value) : null,
    latestWeightDate: latestWeightEntry?.day ?? null,
    latestFatDate: latestFatEntry?.day ?? null,
    leanMassDate: latestPair?.day ?? null,
    pairedSamples: pairs.length,
    fatPercentChange: latestPair && firstPair ? round1(latestPair.fatPercent - firstPair.fatPercent) : null,
    leanMassKg,
    leanMassChangeKg: leanMassKg != null && firstLeanMassKg != null ? round1(leanMassKg - firstLeanMassKg) : null,
    ffmi,
    ffmiNormalized,
    heightCm: heightMeters ? numericHeight : null,
    targetWeightKg,
    toTargetKg: targetWeightKg != null && latestWeight != null ? round1(targetWeightKg - latestWeight) : null,
    note: latestPair
      ? 'Lean mass and FFMI use only exact same-day weight and body-fat entries.'
      : 'Log weight and body-fat percentage on the same date to unlock lean-mass and FFMI tracking.',
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function analyzeLoad(ctx, { endDay = todayKey() } = {}) {
  const dailyMap = new Map();
  const cardioByDay = new Map();
  const sessionsByDay = new Map();
  for (const workout of ctx.workouts) {
    const day = dayKey(workout.start_time);
    if (!day || day > endDay) continue;
    dailyMap.set(day, (dailyMap.get(day) ?? 0) + ctx.load(workout));
    sessionsByDay.set(day, (sessionsByDay.get(day) ?? 0) + 1);
    const totals = ctx.totals(workout);
    if (totals.cardioMinutes) cardioByDay.set(day, (cardioByDay.get(day) ?? 0) + totals.cardioMinutes);
  }
  const loadOn = (day) => dailyMap.get(day) ?? 0;
  const days = [];
  for (let index = 34; index >= 0; index -= 1) days.push(loadOn(addDays(endDay, -index)));

  const acute = sum(days.slice(-7));
  const chronic = sum(days.slice(-28)) / 4;
  const acwr = chronic > 0 ? round2(acute / chronic) : null;
  const acwrZone = acwr == null ? 'no-data' : acwr < 0.8 ? 'undertraining' : acwr <= 1.3 ? 'optimal' : 'spike-risk';
  const currentWeek = days.slice(-7);
  const meanDaily = average(currentWeek);
  const sd = standardDeviation(currentWeek);
  const monotony = sd > 0 ? round2(meanDaily / sd) : null;
  const monotonyMax = acute > 0 && sd === 0;
  const strain = monotony != null ? Math.round(acute * monotony) : null;
  const previousFourWeeks = Array.from({ length: 4 }, (_, index) => sum(days.slice(index * 7, index * 7 + 7)));
  const baseline = average(previousFourWeeks);

  const weeks = [];
  const date = new Date(`${endDay}T12:00:00Z`);
  const dow = date.getUTCDay() || 7;
  const weekStart = addDays(endDay, -(dow - 1));
  for (let index = 11; index >= 0; index -= 1) {
    const start = addDays(weekStart, -index * 7);
    let volume = 0;
    let sessions = 0;
    let cardioMinutes = 0;
    for (let offset = 0; offset < 7; offset += 1) {
      const day = addDays(start, offset);
      if (day > endDay) continue;
      volume += loadOn(day);
      sessions += sessionsByDay.get(day) ?? 0;
      cardioMinutes += cardioByDay.get(day) ?? 0;
    }
    weeks.push({ weekStart: start, volumeKg: Math.round(volume), sessions, cardioMinutes });
  }

  return {
    dailyLoad: days.slice(-28).map((value) => Math.round(value)),
    acuteLoadKg: Math.round(acute),
    chronicWeeklyKg: Math.round(chronic),
    acwr,
    acwrZone,
    monotony,
    monotonySd: round2(sd),
    monotonyMax,
    monotonyWindowDays: 7,
    strain,
    weeklySeries: weeks,
    lastWeekKg: Math.round(acute),
    fourWeekBaselineKg: Math.round(baseline),
    weekOverBaselinePct: baseline > 0 ? round1(((acute - baseline) / baseline) * 100) : null,
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function analyzeExercises(ctx, { limit = 24 } = {}) {
  const grouped = new Map();
  for (const workout of ctx.workouts) {
    const day = dayKey(workout.start_time);
    if (!day) continue;
    for (const [key, stats] of exerciseTotalsByKey(ctx, workout)) {
      if (!stats.title) continue;
      const entry = grouped.get(key) ?? {
        title: stats.title,
        templateId: stats.templateId,
        key,
        sessions: new Set(),
        points: [],
        weightPoints: [],
        bestSet: null,
        bestE1rm: 0,
        bestWeightKg: 0,
      };
      entry.sessions.add(workout.id);
      const topSet = stats.topSet;
      if (topSet && topSet.e1rmKg > 0) {
        entry.points.push({ date: day, x: xDaysAgo(day), y: topSet.e1rmKg });
        if (!entry.bestSet || topSet.e1rmKg > entry.bestE1rm) entry.bestSet = topSet;
      }
      if (stats.heaviestKg > 0) {
        entry.weightPoints.push({ date: day, x: xDaysAgo(day), y: stats.heaviestKg });
        entry.bestWeightKg = Math.max(entry.bestWeightKg, stats.heaviestKg);
      }
      entry.bestE1rm = Math.max(entry.bestE1rm, stats.e1rmKg);
      grouped.set(key, entry);
    }
  }

  const out = [];
  for (const entry of grouped.values()) {
    const points = entry.points.sort((a, b) => a.x - b.x);
    const weightPoints = entry.weightPoints.sort((a, b) => a.x - b.x);
    const weightReg = weightPoints.length >= 2 ? linearRegression(weightPoints) : null;
    const reg = points.length >= MIN_WEIGHT_POINTS ? linearRegression(points) : null;
    const slopeKgPerWeek = reg ? reg.slope * 7 : null;
    const currentE1rm = points.length ? points[points.length - 1].y : entry.bestE1rm;
    const projection = reg
      ? PROJECTION_WEEKS.map((weeks) => ({ weeks, e1rmKg: round1(reg.intercept + reg.slope * weeks * 7) }))
      : null;
    out.push({
      key: entry.key,
      title: entry.title,
      templateId: entry.templateId,
      sessions: entry.sessions.size,
      currentE1rmKg: round1(currentE1rm),
      bestE1rmKg: round1(entry.bestE1rm),
      bestSet: entry.bestSet,
      slopeKgPerWeek: slopeKgPerWeek == null ? null : round2(slopeKgPerWeek),
      r2: reg ? round3(reg.r2) : null,
      projection,
      weeksToNext5kg: reg && slopeKgPerWeek != null && slopeKgPerWeek > 0.1 ? round1(NEXT_MILESTONE_KG / slopeKgPerWeek) : null,
      lastDone: points.length ? points[points.length - 1].date : null,
      bestWeightKg: round1(entry.bestWeightKg),
      series: points.map((point) => ({ date: point.date, e1rmKg: round1(point.y) })),
      weightSeries: weightPoints.map((point) => ({ date: point.date, weightKg: round1(point.y) })),
      weightSlopeKgPerWeek: weightReg ? round2(weightReg.slope * 7) : null,
    });
  }
  return out.sort((a, b) => b.sessions - a.sessions || b.bestE1rmKg - a.bestE1rmKg).slice(0, limit);
}

/** @param {import('../types.js').TrainingContext} ctx */
export function detraining(ctx, { minGapDays = 14 } = {}) {
  const days = [...new Set(ctx.workouts.map((workout) => dayKey(workout.start_time)).filter(Boolean))].sort();
  const gaps = [];
  for (let index = 1; index < days.length; index += 1) {
    const gap = daysBetween(days[index - 1], days[index]);
    if (gap >= minGapDays) {
      gaps.push({
        after: days[index - 1],
        resumed: days[index],
        days: gap,
      });
    }
  }
  const lastDay = days.length ? days[days.length - 1] : null;
  const daysSinceLast = lastDay ? daysBetween(lastDay, todayKey()) : null;
  const longestBreak = gaps.length ? Math.max(...gaps.map((gap) => gap.days)) : 0;
  return {
    daysSinceLast,
    lastWorkout: lastDay,
    currentBreakDays: daysSinceLast,
    longestBreakDays: longestBreak,
    breaks: gaps.slice(-6).reverse(),
    returning: daysSinceLast != null && daysSinceLast >= minGapDays && ctx.workouts.length > 0,
    rampSuggestion:
      daysSinceLast != null && daysSinceLast >= minGapDays
        ? { week1Pct: 60, week2Pct: 75, week3Pct: 90, note: `No training for ${daysSinceLast} days — rebuild volume over three weeks rather than resuming at previous load.` }
        : null,
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function deloadAdvice(ctx, load, { stalls = 0 } = {}) {
  const reasons = [];
  if (load.acwr != null && load.acwr > 1.3) reasons.push({ kind: 'acwr', detail: `Acute:chronic workload ${load.acwr} is above the 1.3 spike threshold.` });
  if (load.monotonyMax) reasons.push({ kind: 'monotony', detail: 'Daily load is perfectly uniform this week — monotony is at its maximum.' });
  else if (load.monotony != null && load.monotony > 2) reasons.push({ kind: 'monotony', detail: `Weekly monotony ${load.monotony} is high — training stress is concentrated.` });
  if (load.weekOverBaselinePct != null && load.weekOverBaselinePct > 25) {
    reasons.push({ kind: 'ramp', detail: `Last week was ${load.weekOverBaselinePct}% above the four-week baseline.` });
  }
  if (stalls >= 3) reasons.push({ kind: 'stalls', detail: `${stalls} exercises have stalled estimated 1RM.` });
  const needed = reasons.length >= 2;
  return {
    needed,
    reasons,
    prescription: needed
      ? { volumeCutPct: reasons.length >= 3 ? 50 : 40, sessions: 1, days: 7, intensityPct: 85, note: 'One week: keep the same exercises, cut working sets and take RPE 6-7.' }
      : null,
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function computeProgress(ctx, { heightCm = null, targetWeightKg = null } = {}) {
  const weight = analyzeWeight(ctx.measurements);
  const measurements = analyzeMeasurements(ctx.measurements);
  const load = analyzeLoad(ctx);
  const exercises = analyzeExercises(ctx);
  const stalls = exercises.filter((entry) => {
    const values = entry.series.map((point) => point.e1rmKg);
    const flat = values.length >= 4 && values.every((value) => value === values[0]);
    return entry.slopeKgPerWeek != null && entry.slopeKgPerWeek <= 0.05 && entry.sessions >= 4 && (flat || entry.r2 > 0.3);
  }).length;
  return {
    generatedAt: new Date().toISOString(),
    weight,
    measurements,
    composition: analyzeComposition(ctx.measurements, { heightCm, targetWeightKg }),
    exercises,
    load,
    detraining: detraining(ctx),
    deload: deloadAdvice(ctx, load, { stalls }),
  };
}

/** @param {import('../types.js').TrainingContext} ctx */
export function volumeTrend(ctx, { weeks = 12 } = {}) {
  const out = [];
  const today = todayKey();
  for (let index = weeks - 1; index >= 0; index -= 1) {
    const end = addDays(today, -index * 7);
    const start = addDays(end, -6);
    let volume = 0;
    let sessions = 0;
    for (const workout of ctx.workouts) {
      const day = dayKey(workout.start_time);
      if (!day || day < start || day > end) continue;
      volume += ctx.totals(workout).volumeKg;
      sessions += 1;
    }
    out.push({ weekStart: start, weekEnd: end, volumeKg: Math.round(volume), sessions });
  }
  return out;
}
