import { slug } from './util.js';

export const MUSCLE_GROUPS = [
  'abdominals',
  'shoulders',
  'biceps',
  'triceps',
  'forearms',
  'quadriceps',
  'hamstrings',
  'calves',
  'glutes',
  'abductors',
  'adductors',
  'lats',
  'upper_back',
  'traps',
  'lower_back',
  'chest',
  'cardio',
  'neck',
  'full_body',
  'other',
];

export const MUSCLE_LABELS = {
  abdominals: 'Abdominals',
  shoulders: 'Shoulders',
  biceps: 'Biceps',
  triceps: 'Triceps',
  forearms: 'Forearms',
  quadriceps: 'Quadriceps',
  hamstrings: 'Hamstrings',
  calves: 'Calves',
  glutes: 'Glutes',
  abductors: 'Abductors',
  adductors: 'Adductors',
  lats: 'Lats',
  upper_back: 'Upper back',
  traps: 'Traps',
  lower_back: 'Lower back',
  chest: 'Chest',
  cardio: 'Cardio',
  neck: 'Neck',
  full_body: 'Full body',
  other: 'Other',
};

export const UPPER_MUSCLES = new Set(['chest', 'upper_back', 'lats', 'traps', 'shoulders', 'biceps', 'triceps', 'forearms', 'neck']);
export const LOWER_MUSCLES = new Set(['quadriceps', 'hamstrings', 'glutes', 'calves', 'abductors', 'adductors']);
export const CORE_MUSCLES = new Set(['abdominals', 'lower_back']);

export const PUSH_MUSCLES = new Set(['chest', 'shoulders', 'triceps']);
export const PULL_MUSCLES = new Set(['lats', 'upper_back', 'biceps', 'traps', 'forearms']);
export const LEG_MUSCLES = new Set(['quadriceps', 'hamstrings', 'glutes', 'calves', 'adductors', 'abductors']);

export const VOLUME_LANDMARKS = {
  chest: { mev: 8, mav: 16, mrv: 22 },
  upper_back: { mev: 10, mav: 18, mrv: 25 },
  lats: { mev: 10, mav: 18, mrv: 25 },
  shoulders: { mev: 8, mav: 16, mrv: 22 },
  biceps: { mev: 6, mav: 14, mrv: 20 },
  triceps: { mev: 6, mav: 12, mrv: 18 },
  forearms: { mev: 2, mav: 8, mrv: 12 },
  quadriceps: { mev: 8, mav: 16, mrv: 22 },
  hamstrings: { mev: 6, mav: 14, mrv: 20 },
  glutes: { mev: 4, mav: 12, mrv: 18 },
  calves: { mev: 6, mav: 12, mrv: 18 },
  abdominals: { mev: 6, mav: 16, mrv: 22 },
  lower_back: { mev: 4, mav: 10, mrv: 14 },
  traps: { mev: 4, mav: 12, mrv: 18 },
  adductors: { mev: 2, mav: 8, mrv: 12 },
  abductors: { mev: 2, mav: 8, mrv: 12 },
  neck: { mev: 2, mav: 6, mrv: 10 },
};

/** @type {Array<[RegExp, string, string[], string | null]>} */
const RULES = [
  [/close grip bench|close-grip bench|cg bench|jm press/, 'triceps', ['chest', 'shoulders'], 'barbell'],
  [/incline.*(press|bench|chest)|incline.*fly/, 'chest', ['shoulders', 'triceps'], null],
  [/decline.*(press|bench)/, 'chest', ['triceps'], null],
  [/bench press|floor press|chest press|pec deck|pec fly|dumbbell fly|cable fly|chest fly/, 'chest', ['triceps', 'shoulders'], null],
  [/push.?up|pushup/, 'chest', ['triceps', 'shoulders'], 'none'],
  [/tricep.*dip|triceps? dip/, 'triceps', ['chest'], 'none'],
  [/chest dip|weighted dip|(^|\W)dips?(\W|$)/, 'chest', ['triceps', 'shoulders'], 'none'],
  [/overhead press|shoulder press|military press|arnold press|push press|seated press|strict press|z press/, 'shoulders', ['triceps'], null],
  [/lateral raise|side raise|lateral raise machine/, 'shoulders', [], null],
  [/front raise/, 'shoulders', [], null],
  [/rear delt|reverse fly|reverse pec|face pull/, 'shoulders', ['upper_back', 'traps'], null],
  [/shrug/, 'traps', ['upper_back'], null],
  [/upright row|high pull/, 'traps', ['shoulders', 'biceps'], 'barbell'],
  [/pull.?up|chin.?up|muscle.?up/, 'lats', ['biceps', 'upper_back'], 'none'],
  [/lat pulldown|lat pull|pulldown|pull down|straight arm pull/, 'lats', ['biceps'], 'machine'],
  [/t.?bar row|bent over row|barbell row|pendlay row|yates row/, 'upper_back', ['lats', 'biceps'], 'barbell'],
  [/seated row|cable row|machine row|chest supported row|chest-supported row|dumbbell row|one arm row|single arm row|meadows row/, 'upper_back', ['lats', 'biceps'], null],
  [/(^|\W)row(\W|$)|inverted row/, 'upper_back', ['lats', 'biceps'], null],
  [/straight leg deadlift|stiff leg deadlift|romanian deadlift|(^|\W)rdl(\W|$)/, 'hamstrings', ['glutes', 'lower_back'], 'barbell'],
  [/rack pull|deficit deadlift|trap bar deadlift|sumo deadlift|deadlift/, 'hamstrings', ['glutes', 'lower_back', 'upper_back', 'traps'], 'barbell'],
  [/good morning/, 'hamstrings', ['lower_back', 'glutes'], 'barbell'],
  [/hip thrust|glute bridge|glute kickback|cable kickback|hip extension/, 'glutes', ['hamstrings'], null],
  [/back extension|hyperextension|superman|reverse hyper/, 'lower_back', ['glutes', 'hamstrings'], null],
  [/hack squat|leg press|belt squat|sissy squat|front squat|goblet squat|smith machine squat|(^|\W)squat(\W|$)/, 'quadriceps', ['glutes', 'hamstrings'], null],
  [/lunge|split squat|step.?up|pistol squat|bulgarian/, 'quadriceps', ['glutes', 'hamstrings'], null],
  [/leg extension|knee extension/, 'quadriceps', [], 'machine'],
  [/leg curl|hamstring curl|nordic curl|glute ham raise/, 'hamstrings', ['calves'], 'machine'],
  [/calf|calve/, 'calves', [], null],
  [/abduct/, 'abductors', ['glutes'], null],
  [/adduct/, 'adductors', [], null],
  [/crunch|sit.?up|ab wheel|hanging (knee|leg) raise|leg raise|knee raise|plank|hollow|russian twist|toe touch|dead bug|pallof|woodchop|mountain climber|cable crunch|dragon flag/, 'abdominals', [], null],
  [/wrist curl|reverse wrist|grip|hand gripper|farmer('|s)? (walk|carry)|plate pinch|dead hang/, 'forearms', [], null],
  [/reverse curl/, 'forearms', ['biceps'], null],
  [/hammer curl|preacher curl|concentration curl|spider curl|drag curl|cable curl|zottman|21s|(^|\W)curl(\W|$)|curl machine/, 'biceps', ['forearms'], null],
  [/tricep|skull ?crusher|pushdown|kickback|overhead extension|diamond press|tate press/, 'triceps', [], null],
  [/neck (flexion|extension)|neck curl|neck harness/, 'neck', [], null],
  [/(run|jog|walk|hike|treadmill|elliptical|stair|stepmill|rowing machine|rower|bike|cycling|swim|sprint|cardio|hiit|jump rope|skipping|sled)/, 'cardio', [], 'none'],
  [/burpee|thruster|clean|snatch|jerk|kettlebell swing|turkish get.?up|wall ball|devil press|swing/, 'full_body', [], null],
];

/** @type {Array<[RegExp, string]>} */
const EQUIPMENT_RULES = [
  [/barbell|ez.?bar|(^|\W)bb(\W|$)/, 'barbell'],
  [/dumbbell|(^|\W)db(\W|$)/, 'dumbbell'],
  [/kettlebell|(^|\W)kb(\W|$)/, 'kettlebell'],
  [/cable|pulley|lat pull/, 'cable'],
  [/smith/, 'machine'],
  [/machine|pec deck|leg press|hack squat/, 'machine'],
  [/band|elastic/, 'resistance_band'],
  [/plate/, 'plate'],
  [/bodyweight|pull.?up|push.?up|dip|plank|(^|\W)squat(\W|$)/, 'none'],
];

export const EQUIPMENT_CATEGORIES = [
  'none',
  'barbell',
  'dumbbell',
  'kettlebell',
  'machine',
  'plate',
  'resistance_band',
  'cable',
  'other',
];

function normalizeMuscle(value) {
  const key = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return MUSCLE_GROUPS.includes(key) ? key : null;
}

export function inferFromTitle(title) {
  const text = String(title ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
  if (!text) return { primary: 'other', secondary: [], equipment: 'other', source: 'inferred' };
  for (const [pattern, primary, secondary, equipment] of RULES) {
    if (!pattern.test(text)) continue;
    const inferredEquipment = equipment ?? EQUIPMENT_RULES.find(([p]) => p.test(text))?.[1] ?? 'other';
    return {
      primary,
      secondary: [...new Set(secondary.filter((muscle) => muscle !== primary))],
      equipment: inferredEquipment,
      source: 'inferred',
    };
  }
  return { primary: 'other', secondary: [], equipment: 'other', source: 'inferred' };
}

export function normalizeTemplate(template) {
  if (!template?.id && !template?.title) return null;
  const primary = normalizeMuscle(template.primary_muscle_group) ?? inferFromTitle(template.title).primary;
  const secondary = Array.isArray(template.secondary_muscle_groups)
    ? template.secondary_muscle_groups.map(normalizeMuscle).filter(Boolean)
    : Array.isArray(template.secondary_muscles)
      ? template.secondary_muscles.map(normalizeMuscle).filter(Boolean)
      : inferFromTitle(template.title).secondary;
  return {
    id: template.id ?? null,
    title: template.title ?? null,
    type: template.type ?? null,
    primary,
    secondary: [...new Set(secondary.filter((muscle) => muscle !== primary))],
    equipment: template.equipment ?? inferFromTitle(template.title).equipment,
    isCustom: !!template.is_custom,
    source: 'hevy',
  };
}

export function buildTaxonomy(templates = [], workouts = []) {
  const byTemplateId = new Map();
  const byTitle = new Map();
  let fromHevy = 0;

  for (const template of templates ?? []) {
    const normalized = normalizeTemplate(template);
    if (!normalized) continue;
    fromHevy += 1;
    if (normalized.id) byTemplateId.set(normalized.id, normalized);
    if (normalized.title) byTitle.set(slug(normalized.title), normalized);
  }

  let inferred = 0;
  let exercises = 0;
  let exercisesFromHevy = 0;
  let exercisesInferred = 0;
  let unclassified = 0;
  const seenTitles = new Map();
  for (const workout of workouts ?? []) {
    for (const exercise of workout.exercises ?? []) {
      exercises += 1;
      const title = exercise.title;
      const id = exercise.exercise_template_id;
      const key = slug(title);
      const matched = id && byTemplateId.has(id) ? byTemplateId.get(id) : byTitle.get(key);
      if (matched?.source === 'hevy') {
        exercisesFromHevy += 1;
        if (matched.primary === 'other') unclassified += 1;
        continue;
      }
      if (matched) {
        exercisesInferred += 1;
        if (matched.primary === 'other') unclassified += 1;
        continue;
      }
      const inference = inferFromTitle(title);
      exercisesInferred += 1;
      if (inference.primary === 'other') unclassified += 1;
      if (!title) continue;
      if (!seenTitles.has(key)) {
        seenTitles.set(key, { ...inference, id: id ?? null, title, type: null, isCustom: true });
        inferred += 1;
      }
      if (id) byTemplateId.set(id, seenTitles.get(key));
    }
  }

  const resolve = (exercise) => {
    if (!exercise) return { primary: 'other', secondary: [], equipment: 'other', source: 'unknown' };
    if (exercise.exercise_template_id && byTemplateId.has(exercise.exercise_template_id)) {
      return byTemplateId.get(exercise.exercise_template_id);
    }
    const byName = byTitle.get(slug(exercise.title));
    if (byName) return byName;
    return inferFromTitle(exercise.title);
  };

  return {
    byTemplateId,
    byTitle,
    resolve,
    hasTemplateData: fromHevy > 0,
    get: (templateId) => (templateId ? byTemplateId.get(templateId) ?? null : null),
    coverage: {
      fromHevy,
      inferred,
      known: byTemplateId.size,
      exercises,
      exercisesFromHevy,
      exercisesInferred,
      unclassified,
      exerciseCoveragePct: exercises ? Math.round((exercisesFromHevy / exercises) * 1000) / 10 : null,
    },
  };
}

export function musclesForExercise(taxonomy, exercise) {
  const entry = taxonomy?.resolve?.(exercise) ?? inferFromTitle(exercise?.title);
  return {
    primary: entry.primary ?? 'other',
    secondary: Array.isArray(entry.secondary) ? entry.secondary : [],
    equipment: entry.equipment ?? 'other',
    source: entry.source ?? 'inferred',
  };
}

export function muscleRegion(muscle) {
  if (UPPER_MUSCLES.has(muscle)) return 'upper';
  if (LOWER_MUSCLES.has(muscle)) return 'lower';
  if (CORE_MUSCLES.has(muscle)) return 'core';
  return muscle === 'cardio' ? 'cardio' : 'other';
}

export function landmarksFor(muscle) {
  return VOLUME_LANDMARKS[muscle] ?? null;
}

export function isPush(muscle) {
  return PUSH_MUSCLES.has(muscle);
}

export function isPull(muscle) {
  return PULL_MUSCLES.has(muscle);
}
