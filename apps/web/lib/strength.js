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

export function estimate1rm(weightKg, reps) {
  const weight = num(weightKg);
  const count = num(reps);
  if (!(weight > 0) || !(count >= 1) || count > MAX_1RM_REPS) return null;
  return (epley(weight, count) + brzycki(weight, count) + lombardi(weight, count)) / 3;
}

export function estimate1rmRpe(weightKg, reps, rpe) {
  const weight = num(weightKg);
  const count = num(reps);
  if (!(weight > 0) || !(count >= 1)) return null;
  const rating = Number(rpe);
  const rir = Number.isFinite(rating) && rating > 0 ? clamp(10 - rating, 0, 6) : 0;
  const effectiveReps = Math.min(FATIGUE_MAX_REPS, count + rir);
  if (effectiveReps > FATIGUE_MAX_REPS) return null;
  return (epley(weight, effectiveReps) + brzycki(weight, effectiveReps) + lombardi(weight, effectiveReps)) / 3;
}

export function estimate1rmBand(weightKg, reps, rpe) {
  const weight = num(weightKg);
  const count = num(reps);
  if (!(weight > 0) || !(count >= 1)) return null;
  const rating = Number(rpe);
  const rir = Number.isFinite(rating) && rating > 0 ? clamp(10 - rating, 0, 6) : 0;
  const effectiveReps = Math.min(FATIGUE_MAX_REPS, count + rir);
  const values = [epley(weight, effectiveReps), brzycki(weight, effectiveReps), lombardi(weight, effectiveReps)];
  const low = Math.min(...values);
  const high = Math.max(...values);
  const mid = (low + high) / 2;
  return {
    kg: round1(mid),
    lowKg: round1(low),
    highKg: round1(high),
    spreadPct: mid > 0 ? Math.round(((high - low) / mid) * 1000) / 10 : 0,
    effectiveReps: Math.round(effectiveReps * 10) / 10,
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

const TIERS = ['untrained', 'novice', 'intermediate', 'advanced', 'elite'];

export function classifyRelativeStrength(ratio, ratios) {
  if (!(ratio > 0)) return null;
  let tier = 'untrained';
  for (let i = 0; i < ratios.length; i += 1) {
    if (ratio >= ratios[i]) tier = TIERS[i];
  }
  const nextIndex = TIERS.indexOf(tier) + 1;
  const next = ratios[nextIndex] ?? null;
  return {
    tier,
    ratio: Math.round(ratio * 100) / 100,
    nextTier: next == null ? null : TIERS[nextIndex],
    toNextKgRatio: next == null ? null : Math.round((next - ratio) * 100) / 100,
  };
}

export function matchReferenceLift(title) {
  const text = String(title ?? '').toLowerCase();
  for (const [key, entry] of Object.entries(STRENGTH_REFERENCE)) {
    if (entry.patterns.some((pattern) => pattern.test(text))) return { key, ...entry };
  }
  return null;
}
