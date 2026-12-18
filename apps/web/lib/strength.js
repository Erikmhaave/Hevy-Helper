import { clamp, num, round1 } from './util.js';

export const MAX_1RM_REPS = 12;
export const FATIGUE_MAX_REPS = 15;

export function epley(weightKg, reps) {
  return weightKg * (1 + reps / 30);
}

export function brzycki(weightKg, reps) {
  return (weightKg * 36) / (37 - reps);
}

export function lombardi(weightKg, reps) {
  return weightKg * Math.pow(reps, 0.1);
}

function effectiveRepsFor(reps, rpe) {
  const count = num(reps);
  if (!Number.isInteger(count) || count < 1 || count > MAX_1RM_REPS) return null;
  const rating = Number(rpe);
  const rir = Number.isFinite(rating) && rating > 0 ? clamp(10 - rating, 0, 6) : 0;
  const effectiveReps = count + rir;
  if (effectiveReps > FATIGUE_MAX_REPS) return null;
  return { count, effectiveReps, rir };
}

function formulaMean(weight, reps) {
  return (epley(weight, reps) + brzycki(weight, reps) + lombardi(weight, reps)) / 3;
}

export function estimate1rm(weightKg, reps) {
  const weight = num(weightKg);
  const count = num(reps);
  if (!(weight > 0) || !Number.isInteger(count) || count < 1 || count > MAX_1RM_REPS) return null;
  return formulaMean(weight, count);
}

export function estimate1rmRpe(weightKg, reps, rpe) {
  const weight = num(weightKg);
  const adjusted = effectiveRepsFor(reps, rpe);
  if (!(weight > 0) || !adjusted) return null;
  return formulaMean(weight, adjusted.effectiveReps);
}

export function estimate1rmBand(weightKg, reps, rpe) {
  const weight = num(weightKg);
  const adjusted = effectiveRepsFor(reps, rpe);
  if (!(weight > 0) || !adjusted) return null;
  const { count, effectiveReps, rir } = adjusted;
  const values = [epley(weight, effectiveReps), brzycki(weight, effectiveReps), lombardi(weight, effectiveReps)];
  const low = Math.min(...values);
  const high = Math.max(...values);
  const mean = formulaMean(weight, effectiveReps);
  return {
    kg: round1(mean),
    lowKg: round1(low),
    highKg: round1(high),
    spreadPct: mean > 0 ? Math.round(((high - low) / mean) * 1000) / 10 : 0,
    reps: count,
    effectiveReps,
    rir,
  };
}

export function bestE1rmForSets(sets) {
  /** @type {{ e1rmKg: number, weightKg: number, reps: number, rpe: number | null } | null} */
  let best = null;
  for (const set of sets ?? []) {
    const estimate = estimate1rmRpe(set.weight_kg, set.reps, set.rpe);
    if (estimate == null) continue;
    if (!best || estimate > best.e1rmKg) {
      best = { e1rmKg: round1(estimate), weightKg: round1(num(set.weight_kg)), reps: num(set.reps), rpe: num(set.rpe) || null };
    }
  }
  return best;
}

export function warmupRamp(workingWeightKg, { barKg = 20, steps = [0.4, 0.6, 0.8, 0.9], reps = [8, 5, 3, 1] } = {}) {
  const weight = num(workingWeightKg);
  if (!(weight > barKg * 1.5)) return [];
  const plan = [];
  const seen = new Set();
  steps.forEach((pct, index) => {
    const raw = weight * pct;
    const rounded = Math.max(barKg, Math.round(raw / 2.5) * 2.5);
    if (rounded >= weight || seen.has(rounded)) return;
    seen.add(rounded);
    plan.push({ pct: Math.round(pct * 100), weightKg: rounded, reps: reps[index] ?? 5 });
  });
  return plan;
}

export const STRENGTH_REFERENCE = {
  bench: { label: 'Bench press', patterns: [/bench press/, /chest press/], ratios: [0.5, 0.75, 1.25, 1.6, 2] },
  squat: { label: 'Squat', patterns: [/squat/], ratios: [0.75, 1, 1.5, 2, 2.5] },
  deadlift: { label: 'Deadlift', patterns: [/deadlift/], ratios: [1, 1.25, 1.75, 2.25, 2.75] },
  overheadPress: { label: 'Overhead press', patterns: [/overhead press|shoulder press|military press/], ratios: [0.35, 0.5, 0.8, 1, 1.2] },
  row: { label: 'Row', patterns: [/row/], ratios: [0.5, 0.75, 1, 1.25, 1.5] },
  pullUp: { label: 'Weighted pull-up', patterns: [/pull.?up|chin.?up/], ratios: [0, 0.1, 0.25, 0.45, 0.65] },
};

const TIERS = ['untrained', 'novice', 'intermediate', 'advanced', 'elite', 'world_class'];

export function classifyRelativeStrength(ratio, ratios) {
  if (!(ratio > 0) || !Array.isArray(ratios) || !ratios.length) return null;
  let level = 0;
  while (level < ratios.length && ratio >= ratios[level]) level += 1;
  const next = level < ratios.length ? ratios[level] : null;
  return {
    tier: TIERS[Math.min(level, TIERS.length - 1)],
    ratio: Math.round(ratio * 100) / 100,
    nextTier: next == null ? null : TIERS[level + 1] ?? null,
    toNextKgRatio: next == null ? null : Math.round(Math.max(0, next - ratio) * 100) / 100,
  };
}

export function matchReferenceLift(title) {
  const text = String(title ?? '').toLowerCase();
  for (const [key, entry] of Object.entries(STRENGTH_REFERENCE)) {
    if (entry.patterns.some((pattern) => pattern.test(text))) return { key, ...entry };
  }
  return null;
}
