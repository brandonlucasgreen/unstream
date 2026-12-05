// Keeping a tool call well inside a function's time limit.
//
// A Netlify function that runs past its limit is killed with nothing sent, so a tool that waits
// on live sources races them against a deadline and answers with what it has.

export const TIMED_OUT = Symbol('timed out');

/** The promise's value, or TIMED_OUT when it hasn't settled within `ms`. */
export async function withinDeadline<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run `work` over `items`, at most `limit` at a time, keeping their order. Once `signal` aborts
 * (a deadline passed and nobody will read the answers), no further item is started; an item
 * never started is left `undefined`. Work already running finishes on its own timeout.
 */
export async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<R>,
  signal?: AbortSignal,
): Promise<(R | undefined)[]> {
  const results: (R | undefined)[] = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length && !signal?.aborted) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}
