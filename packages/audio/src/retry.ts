/**
 * Wrap an async step that should run once and then be reused (load a module, make a node):
 * - calls made while an attempt is running share that attempt;
 * - a result that succeeded is kept and returned to every later call;
 * - a failure is not kept: every caller of that attempt sees it, and the next call starts a new attempt.
 *
 * Caching the bare promise (`p ??= make()`) would keep a rejected promise forever, so one failure would fail
 * every later call even after the cause was gone.
 */
export function shareUntilFailure<T>(make: () => Promise<T>): () => Promise<T> {
  let current: Promise<T> | null = null;
  return () => {
    if (current) return current;
    let attempt: Promise<T>;
    try {
      attempt = make();
    } catch (e) {
      return Promise.reject(e);
    }
    current = attempt;
    // Registered before any caller's handler, so the slot is already free when a caller sees the failure.
    // Callers get `attempt` itself (no extra hop), and they still see its rejection.
    attempt.then(
      () => undefined,
      () => {
        if (current === attempt) current = null;
      },
    );
    return attempt;
  };
}
