/**
 * @param {import('./store.js').SecureFileStore} store
 */
export function createWebhookRegistrar(store) {
  /** @type {Map<string, Promise<boolean>>} */
  const pending = new Map();

  return async (userId, workoutId) => {
    const key = `${userId}:${workoutId}`;
    let registration = pending.get(key);
    const owner = !registration;
    if (!registration) {
      registration = (async () => {
        if (store.get(key)) return true;
        await store.setAsync(key, {
          userId,
          workoutId,
          status: 'pending',
          attempts: 0,
          receivedAt: new Date().toISOString(),
          nextAttemptAt: 0,
          lastError: null,
        });
        return false;
      })();
      pending.set(key, registration);
    }
    try {
      const duplicate = await registration;
      return owner ? duplicate : true;
    } finally {
      if (pending.get(key) === registration) pending.delete(key);
    }
  };
}
