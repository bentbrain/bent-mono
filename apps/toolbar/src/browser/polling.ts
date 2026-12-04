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

// Repeated focus and visibility events within this window share one run.
const WAKE_GAP_MS = 1000;

export interface Poller {
  // Runs now, unless a run started within the last second, then reschedules.
  wake: () => void;
  // Restarts the wait with the current delay.
  reschedule: () => void;
  stop: () => void;
}

// Runs `run` every `delay()` milliseconds while the page is visible. Polling
// stops while the page is hidden and runs at once when the page returns or the
// frame regains focus. The caller makes the first run.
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
  // The caller's first run doesn't count, so an early wake still runs.
  let last = Number.NEGATIVE_INFINITY;
  const schedule = () => {
    if (timer !== undefined) environment.clearTimeout(timer);
    timer = undefined;
    if (stopped || page.visibilityState === 'hidden') return;
    timer = environment.setTimeout(tick, delay());
  };
  const tick = () => {
    if (stopped) return;
    last = environment.now();
    run();
    schedule();
  };
  const wake = () => {
    if (page.visibilityState !== 'hidden' && environment.now() - last >= WAKE_GAP_MS) tick();
    else schedule();
  };
  page.addEventListener('visibilitychange', wake);
  frame.addEventListener('focus', wake);
  schedule();
  return {
    wake,
    reschedule: schedule,
    stop: () => {
      stopped = true;
      if (timer !== undefined) environment.clearTimeout(timer);
      page.removeEventListener('visibilitychange', wake);
      frame.removeEventListener('focus', wake);
    },
  };
}
