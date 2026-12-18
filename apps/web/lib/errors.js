/** @param {unknown} value */
function property(value, key) {
  if (!value || typeof value !== 'object' || !(key in value)) return undefined;
  return /** @type {Record<string, unknown>} */ (value)[key];
}

/** @param {unknown} value @param {string} [fallback] */
export function errorMessage(value, fallback = 'Unknown error') {
  const message = property(value, 'message');
  return typeof message === 'string' && message ? message : fallback;
}

/** @param {unknown} value */
export function errorCode(value) {
  const code = property(value, 'code');
  return typeof code === 'string' ? code : undefined;
}

/** @param {unknown} value */
export function errorStatusCode(value) {
  const status = property(value, 'statusCode');
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined;
}

/** @param {unknown} value */
export function errorName(value) {
  const name = property(value, 'name');
  return typeof name === 'string' ? name : '';
}
