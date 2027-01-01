import type { SchedulerSystem } from '../core/SchedulerSystem.ts';


/** How long a slice may take, in milliseconds: as long as what's left of the tick allows, within these */
const SLICE_MIN_MS = 4;
const SLICE_MAX_MS = 12;


/**
 * Runs a function in an idle task of its own, or soon, if there's no scheduler.
 * If a reset cancels the task, it's queued again: the work still needs doing.
 * @param scheduler - The scheduler, if there is one
 * @param fn - The function
 * @return Promise fulfilled when the function has run, or rejected if it throws
 */
export function utilRunIdleAsync(scheduler: SchedulerSystem | undefined, fn: () => void): Promise<void> {
  if (!scheduler) {
    return Promise.resolve().then(fn);
  }
  return scheduler.schedule(fn, { priority: 'idle' })
    .catch((err: Error) => {
      if (err?.name === 'AbortError') return utilRunIdleAsync(scheduler, fn);
      throw err;
    });
}


/**
 * Calls a function for each of some items in order, a slice of them at a time, in idle tasks (or
 * all at once, if there's no scheduler). This keeps a big job from being one long task. Each item
 * should take a few milliseconds at most, because a slice only ends between items.
 * @param scheduler - The scheduler, if there is one
 * @param items - The items
 * @param fn - Called with each item
 * @return Promise fulfilled when all the items are done, or rejected if the function throws
 */
export function utilRunSlicesAsync<T>(scheduler: SchedulerSystem | undefined, items: T[], fn: (item: T) => void): Promise<void> {
  let next = 0;

  const slice = (): void => {
    const ms = scheduler ? Math.min(SLICE_MAX_MS, Math.max(SLICE_MIN_MS, scheduler.timeRemaining())) : Infinity;
    const deadline = performance.now() + ms;
    while (next < items.length) {
      fn(items[next++]);
      if (performance.now() >= deadline) break;
    }
  };

  const go = (): Promise<void> => utilRunIdleAsync(scheduler, slice)
    .then(() => (next < items.length) ? go() : undefined);
  return go();
}
