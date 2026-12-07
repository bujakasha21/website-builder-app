/**
 * The studio holds one plan at a time, and uploads and renders run for seconds. These two rules keep a slow result
 * from landing in the wrong plan: a newer upload always wins over an older one still running, and a result is written
 * only into the plan (session `id`) it was started for.
 */

/** Upload tickets: each upload takes one; a ticket is live only while no newer one was taken. */
export function latest() {
  let n = 0;
  return { take: () => ++n, isLatest: (t: number) => t === n };
}

/** A change made for plan `tag`, applied to the plan open now: the changed plan, or null when another plan is open. */
export function applyTo<S extends { id?: string }>(open: S | null, tag: string | undefined, fn: (x: S) => S): S | null {
  if (!open || open.id !== tag) return null;
  return fn(open);
}

export const newSessionId = () => `ps-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
