interface EventSource<Type extends string> {
  addEventListener: (type: Type, listener: () => void) => void;
  removeEventListener: (type: Type, listener: () => void) => void;
}

export interface PollingEnvironment<Timer> {
  document: EventSource<'visibilitychange'> & { visibilityState: string };
  window: EventSource<'focus'>;
  setTimeout: (callback: () => void, delay: number) => Timer;
  clearTimeout: (timer: Timer) => void;
  now: () => number;
}

const browser = (): PollingEnvironment<number> => ({
  document,
  window,
  setTimeout: (callback, delay) => window.setTimeout(callback, delay),
  clearTimeout: (timer) => {
    window.clearTimeout(timer);
  },
  now: () => Date.now(),
});

// Events and wakes within this window share one run.
const WAKE_GAP_MS = 1000;

export interface Poller {
  // Runs now unless any run started within the last second; then restarts the
  // wait with the current delay.
  wake: () => void;
  // Restarts the wait with the current delay.
  reschedule: () => void;
  stop: () => void;
}

// Runs `run` at once, then every `delay()` milliseconds while the page is
// visible. Polling stops while the page is hidden. Returning to the page or
// focusing the frame runs it at once; a visibility change and a focus that
// arrive together share that run.
export function pollWhileVisible(run: () => void, delay: () => number): Poller {
  return pollIn(browser(), run, delay);
}

export function pollIn<Timer>(
  environment: PollingEnvironment<Timer>,
  run: () => void,
  delay: () => number,
): Poller {
  const { document: page, window: frame } = environment;
  let timer: Timer | undefined;
  let stopped = false;
  let lastRun = Number.NEGATIVE_INFINITY;
  let lastResume = Number.NEGATIVE_INFINITY;
  const hidden = () => page.visibilityState === 'hidden';
  const schedule = () => {
    if (timer !== undefined) environment.clearTimeout(timer);
    timer = undefined;
    if (stopped || hidden()) return;
    timer = environment.setTimeout(tick, delay());
  };
  const tick = () => {
    if (stopped) return;
    lastRun = environment.now();
    run();
    schedule();
  };
  // Only an earlier return to the page suppresses this one, so a return right
  // after a routine poll still catches up at once.
  const resume = () => {
    if (!hidden() && environment.now() - lastResume >= WAKE_GAP_MS) {
      lastResume = environment.now();
      tick();
    } else schedule();
  };
  const wake = () => {
    if (!hidden() && environment.now() - lastRun >= WAKE_GAP_MS) tick();
    else schedule();
  };
  page.addEventListener('visibilitychange', resume);
  frame.addEventListener('focus', resume);
  tick();
  return {
    wake,
    reschedule: schedule,
    stop: () => {
      stopped = true;
      if (timer !== undefined) environment.clearTimeout(timer);
      page.removeEventListener('visibilitychange', resume);
      frame.removeEventListener('focus', resume);
    },
  };
}
