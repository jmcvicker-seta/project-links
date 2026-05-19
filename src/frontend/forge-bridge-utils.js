/**
 * Wrap resolver calls with a timeout and retries for transient Custom UI bridge errors.
 */
function raceWithTimeout(promise, ms, label) {
  if (!ms || ms <= 0) return promise;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => {
        reject(new Error(`${label} timed out after ${ms}ms`));
      }, ms);
    }),
  ]);
}

const TRANSIENT_BRIDGE = /bridge message|window did not load|did not load after/i;

/**
 * Retry resolver calls that fail while the iframe bridge is still settling.
 * `perAttemptTimeoutMs` avoids an infinite spinner if the tunnel or resolver never responds.
 */
export async function invokeWithBridgeRetry(fn, options = {}) {
  const { attempts = 3, baseDelayMs = 500, perAttemptTimeoutMs = 45000 } = options;
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await raceWithTimeout(fn(), perAttemptTimeoutMs, 'Resolver invoke');
    } catch (e) {
      lastErr = e;
      const msg = e?.message != null ? String(e.message) : String(e);
      const retry = i < attempts - 1 && TRANSIENT_BRIDGE.test(msg);
      if (!retry) throw e;
      await new Promise((r) => setTimeout(r, baseDelayMs * (i + 1)));
    }
  }
  throw lastErr;
}
