/**
 * Shared domain types for the Hevy data model and the local training cache.
 * These back the JSDoc annotations in `lib/` and `server.js`; they are erased at
 * runtime and never shipped to the browser.
 */

export type SetType =
  | 'normal'
  | 'warmup'
  | 'dropset'
  | 'failure'
  | 'reps_only'
  | 'bodyweight_reps'
  | 'bodyweight_assisted_reps'
  | 'duration'
  | 'weight_duration'
  | 'distance_duration'
  | 'short_distance_weight';

export interface SetEntry {
  index?: number | null;
  type?: SetType | string | null;
  weight_kg?: number | null;
  reps?: number | null;
  distance_meters?: number | null;
  duration_seconds?: number | null;
  custom_metric?: number | null;
  rpe?: number | null;
}

export interface Exercise {
  index?: number | null;
  title?: string | null;
  notes?: string | null;
  exercise_template_id?: string | null;
  superset_id?: string | null;
  rest_seconds?: number | null;
  sets?: SetEntry[] | null;
}

export interface Workout {
  id: string;
  title?: string | null;
  description?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  exercises?: Exercise[] | null;
}

export interface Measurement {
  date?: string | null;
  weight_kg?: number | null;
  fat_percent?: number | null;
  lean_mass_kg?: number | null;
  [girth: string]: number | string | null | undefined;
}

export interface ExerciseTemplate {
  id: string;
  title?: string | null;
  type?: string | null;
  primary_muscle_group?: string | null;
  secondary_muscle_groups?: string[] | null;
  equipment?: string | null;
}

export interface Routine {
  id: string;
  title?: string | null;
  folder_id?: number | null;
  notes?: string | null;
  exercises?: Array<{ title?: string | null; exercise_template_id?: string | null }> | null;
}

export interface Profile {
  height_cm?: number | null;
  weight_unit?: string | null;
  [field: string]: unknown;
}

export interface CachedData {
  workouts?: Workout[] | null;
  measurements?: Measurement[] | null;
  templates?: ExerciseTemplate[] | null;
  routines?: Routine[] | null;
  profile?: Profile | null;
  syncedAt?: string | null;
  lastCompleteSyncAt?: string | null;
  measurementsSyncedAt?: string | null;
  templatesSyncedAt?: string | null;
  routinesSyncedAt?: string | null;
  scopeWarnings?: string[] | null;
}

/** A normalized working set, as produced by `normalizeSet` in `lib/sets.js`. */
export interface NormalizedSet {
  type: SetType | string;
  isWarmup: boolean;
  reps: number;
  seconds: number;
  meters: number;
  weightKg: number;
  loggedWeightKg: number;
  effectiveWeightKg: number;
  volumeKg: number;
  effectiveSets: number;
  e1rmKg: number;
  rpe: number | null;
  kind: string;
}

/** Per-exercise aggregate for one session, as produced by `context.exerciseTotals`. */
export interface TopSet {
  weightKg: number;
  effectiveWeightKg: number;
  reps: number;
  rpe: number | null;
  e1rmKg: number;
  band: unknown;
}

export interface ExerciseTotals {
  title: string;
  templateId: string | null;
  kind: string;
  sets: number;
  effectiveSets: number;
  volumeKg: number;
  reps: number;
  seconds: number;
  meters: number;
  heaviestKg: number;
  topSet: TopSet | null;
  topReps: number;
  e1rmKg: number;
  avgRpe: number | null;
  rpeLogged: number;
  rpeMissing: number;
  bodyweightSets: number;
  bodyweightMissingSets: number;
  cardioMinutes: number;
  distanceMeters: number;
  muscles: { primary: string; secondary: string[] };
  [field: string]: unknown;
}

/** Per-session aggregate, as produced by `context.totals`. */
export interface WorkoutTotals {
  volumeKg: number;
  sets: number;
  effectiveSets: number;
  reps: number;
  heaviestKg: number;
  durationMin: number | null;
  densityKgPerMin: number | null;
  avgRpe: number | null;
  rpeLogged: number;
  rpeMissing: number;
  bodyweightSets: number;
  bodyweightMissingSets: number;
  assistedSets: number;
  invalidSets: number;
  cardioMinutes: number;
  distanceMeters: number;
  warmupSets: number;
  unweightedSets: number;
  [field: string]: unknown;
}

/** The resolved muscle-group taxonomy built by `buildTaxonomy`. */
export interface Taxonomy {
  byTemplateId: Map<string, MuscleInfo>;
  byTitle: Map<string, MuscleInfo>;
  resolve: (exercise?: Exercise | null) => MuscleInfo;
  hasTemplateData: boolean;
  get: (templateId?: string | null) => MuscleInfo | null;
  coverage: {
    fromHevy: number;
    inferred: number;
    known: number;
    exercises: number;
    exercisesFromHevy: number;
    exercisesInferred: number;
    unclassified: number;
    exerciseCoveragePct: number | null;
  };
}

/** The read-only training context built once per request by `createTrainingContext`. */
export interface TrainingContext {
  workouts: Workout[];
  measurements: Measurement[];
  taxonomy: Taxonomy;
  profile: Profile | null;
  syncedAt: string | null;
  lastCompleteSyncAt: string | null;
  templatesSyncedAt: string | null;
  routines: Routine[];
  routinesSyncedAt: string | null;
  scopeWarnings: string[];
  exclusions: {
    invalidWorkouts: number;
    futureWorkouts: number;
    invalidMeasurements: number;
    futureMeasurements: number;
  };
  bodyweightFor: (iso: string | null | undefined) => { weightKg: number; distance: number; day: string } | null;
  bodyweightKg: (iso: string | null | undefined) => number | null;
  totals: (workout: Workout) => WorkoutTotals;
  load: (workout: Workout) => number;
  exerciseTotals: (workout: Workout, exercise: Exercise) => ExerciseTotals;
  muscleAttribution: (workout: Workout) => Map<string, number>;
  _exerciseIndex?: Map<string, ExerciseRecord>;
}

/** An entry in a muscle-group taxonomy map. */
export interface MuscleInfo {
  primary: string;
  secondary: string[];
  equipment?: string;
  source?: string;
}

/** One PR recorded inside an exercise record. */
export interface PrEntry {
  date: string;
  kind: string;
  value: number;
  workoutId: string;
  [field: string]: unknown;
}

/** One session of an exercise, as stored in the exercise index. */
export interface ExerciseSession {
  date: string;
  workoutId: string;
  workoutTitle: string | null;
  volumeKg: number;
  sets: number;
  effectiveSets: number;
  reps: number;
  avgRpe: number | null;
  topSet: TopSet | null;
  topReps: number;
  e1rmKg: number;
  heaviestKg: number;
  kind: string;
  isPr: boolean;
  prKinds: string[];
}

/** One exercise in the exercise index built by `buildExerciseIndex`. */
export interface ExerciseRecord {
  key: string;
  title: string;
  templateId: string | null;
  kind: string;
  muscles: { primary: string; secondary: string[] };
  sessions: ExerciseSession[];
  bestWeightKg: number;
  bestReps: number;
  bestE1rmKg: number;
  bestSet: TopSet | null;
  bestVolumeKg: number;
  firstDone: string | null;
  lastDone: string | null;
  prs: PrEntry[];
}

/** One muscle group's row in the balance report. */
export interface MuscleBalanceEntry {
  muscle: string;
  sets: number;
  effectiveSets: number;
  sessions: number;
  status: { code: string; label: string };
  landmark: { mev: number; mav: number; mrv: number } | null;
  [field: string]: unknown;
}
