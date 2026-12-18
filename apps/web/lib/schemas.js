export function isRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function record(value, path) {
  if (!isRecord(value)) throw new Error(`${path} must be an object`);
  return value;
}

function array(value, path) {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  return value;
}

function optionalString(value, path) {
  if (value != null && typeof value !== 'string') throw new Error(`${path} must be a string or null`);
}

function optionalNumber(value, path) {
  if (value != null && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw new Error(`${path} must be a finite number or null`);
  }
}

function optionalBoolean(value, path) {
  if (value != null && typeof value !== 'boolean') throw new Error(`${path} must be a boolean or null`);
}

function records(value, path) {
  return array(value, path).map((entry, index) => record(entry, `${path}[${index}]`));
}

export function validateCachedData(value) {
  const cached = record(value, 'cache');
  for (const field of ['workouts', 'measurements', 'templates', 'routines', 'scopeWarnings', 'syncWarnings']) {
    if (cached[field] != null) array(cached[field], `cache.${field}`);
  }
  for (const [index, workout] of records(cached.workouts ?? [], 'cache.workouts').entries()) {
    if (typeof workout.start_time !== 'string' || !workout.start_time) throw new Error(`cache.workouts[${index}].start_time is required`);
    optionalString(workout.id, `cache.workouts[${index}].id`);
    optionalString(workout.title, `cache.workouts[${index}].title`);
    if (workout.exercises != null) {
      for (const [exerciseIndex, exercise] of records(workout.exercises, `cache.workouts[${index}].exercises`).entries()) {
        optionalString(exercise.title, `cache.workouts[${index}].exercises[${exerciseIndex}].title`);
        optionalString(exercise.exercise_template_id, `cache.workouts[${index}].exercises[${exerciseIndex}].exercise_template_id`);
        if (exercise.sets != null) records(exercise.sets, `cache.workouts[${index}].exercises[${exerciseIndex}].sets`);
      }
    }
  }
  for (const [index, measurement] of records(cached.measurements ?? [], 'cache.measurements').entries()) {
    if (typeof measurement.date !== 'string' || !measurement.date) throw new Error(`cache.measurements[${index}].date is required`);
  }
  for (const [index, template] of records(cached.templates ?? [], 'cache.templates').entries()) {
    optionalString(template.id, `cache.templates[${index}].id`);
    optionalString(template.title, `cache.templates[${index}].title`);
  }
  records(cached.routines ?? [], 'cache.routines');
  if (cached.profile != null) record(cached.profile, 'cache.profile');
  for (const field of [
    'syncedAt',
    'lastSyncAttemptAt',
    'lastCompleteSyncAt',
    'lastEventSync',
    'measurementsSyncedAt',
    'templatesSyncedAt',
    'routinesSyncedAt',
    'syncMode',
    'syncStatus',
  ]) {
    optionalString(cached[field], `cache.${field}`);
  }
  optionalNumber(cached.remoteCount, 'cache.remoteCount');
  return cached;
}

export function validateSession(value) {
  const session = record(value, 'session');
  optionalString(session.state, 'session.state');
  optionalString(session.mistralKey, 'session.mistralKey');
  optionalNumber(session.createdAt, 'session.createdAt');
  if (session.tokens != null) {
    const tokens = record(session.tokens, 'session.tokens');
    if (typeof tokens.access_token !== 'string' || !tokens.access_token) throw new Error('session.tokens.access_token is required');
    if (typeof tokens.refresh_token !== 'string' || !tokens.refresh_token) throw new Error('session.tokens.refresh_token is required');
    for (const field of ['user_id', 'username', 'profile_pic', 'weight_unit']) optionalString(tokens[field], `session.tokens.${field}`);
    optionalNumber(tokens.expires_at, 'session.tokens.expires_at');
  }
  return session;
}

export function validateGoals(value) {
  const goals = record(value, 'goals');
  for (const field of ['heightCm', 'bodyweightGoalKg', 'bodyFatGoalPct', 'weeklySessionTarget', 'deloadEveryWeeks']) {
    optionalNumber(goals[field], `goals.${field}`);
  }
  for (const field of ['targetDate', 'updatedAt']) optionalString(goals[field], `goals.${field}`);
  if (goals.liftGoals != null) {
    for (const [index, goal] of records(goals.liftGoals, 'goals.liftGoals').entries()) {
      if (typeof goal.exercise !== 'string' || !goal.exercise) throw new Error(`goals.liftGoals[${index}].exercise is required`);
      optionalNumber(goal.targetKg, `goals.liftGoals[${index}].targetKg`);
      optionalString(goal.targetDate, `goals.liftGoals[${index}].targetDate`);
    }
  }
  return goals;
}

export function validateChat(value) {
  const chat = record(value, 'chat');
  optionalString(chat.updatedAt, 'chat.updatedAt');
  for (const [index, message] of records(chat.messages ?? [], 'chat.messages').entries()) {
    if (!['user', 'assistant'].includes(message.role)) throw new Error(`chat.messages[${index}].role is invalid`);
    if (typeof message.content !== 'string') throw new Error(`chat.messages[${index}].content must be a string`);
    optionalString(message.at, `chat.messages[${index}].at`);
    optionalString(message.error, `chat.messages[${index}].error`);
    optionalBoolean(message.cancelled, `chat.messages[${index}].cancelled`);
    if (message.toolCalls != null) array(message.toolCalls, `chat.messages[${index}].toolCalls`);
    if (message.meta != null) record(message.meta, `chat.messages[${index}].meta`);
  }
  return chat;
}

export function validateWebhook(value) {
  const webhook = record(value, 'webhook');
  if (typeof webhook.userId !== 'string' || !webhook.userId) throw new Error('webhook.userId is required');
  if (typeof webhook.workoutId !== 'string' || !webhook.workoutId) throw new Error('webhook.workoutId is required');
  if (!['pending', 'completed'].includes(webhook.status)) throw new Error('webhook.status is invalid');
  optionalNumber(webhook.attempts, 'webhook.attempts');
  optionalNumber(webhook.nextAttemptAt, 'webhook.nextAttemptAt');
  optionalString(webhook.receivedAt, 'webhook.receivedAt');
  optionalString(webhook.completedAt, 'webhook.completedAt');
  optionalString(webhook.lastError, 'webhook.lastError');
  return webhook;
}
