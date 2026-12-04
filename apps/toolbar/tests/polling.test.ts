import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestRuns, pollIn, type PollingEnvironment } from '../src/browser/polling.js';

function fakeBrowser() {
  let time = 0;
  let nextId = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const listeners = {
    document: new Map<string, () => void>(),
    window: new Map<string, () => void>(),
  };
  const target = (map: Map<string, () => void>) => ({
    addEventListener: (type: string, listener: () => void) => map.set(type, listener),
    removeEventListener: (type: string) => map.delete(type),
  });
  const page = {
    visibilityState: 'visible',
    ...target(listeners.document),
  };
  const environment: PollingEnvironment<number> = {
    document: page,
    window: target(listeners.window),
    setTimeout: (callback: () => void, delay: number) => {
      timers.set(++nextId, { at: time + delay, callback });
      return nextId;
    },
    clearTimeout: (timer) => {
      timers.delete(timer);
    },
    now: () => time,
  };
  const advance = (ms: number) => {
    const end = time + ms;
    for (;;) {
      const due = [...timers]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      time = due[1].at;
      due[1].callback();
    }
    time = end;
  };
  const setVisibility = (state: 'visible' | 'hidden') => {
    page.visibilityState = state;
    listeners.document.get('visibilitychange')?.();
  };
  const focus = () => listeners.window.get('focus')?.();
  const blur = () => listeners.window.get('blur')?.();
  return { environment, advance, setVisibility, focus, blur, timers, listeners };
}
void test('runs at once, then at the current delay while the page is visible', () => {
  const browser = fakeBrowser();
  let runs = 0;
  let delay = 30_000;
  pollIn(
    browser.environment,
    () => runs++,
    () => delay,
  );
  assert.equal(runs, 1);
  browser.advance(29_999);
  assert.equal(runs, 1);
  browser.advance(1);
  assert.equal(runs, 2);
  delay = 5_000;
  browser.advance(30_000);
  assert.equal(runs, 3);
  browser.advance(5_000);
  assert.equal(runs, 4);
});

void test('the first run happens while hidden, then waits for the page', () => {
  const browser = fakeBrowser();
  browser.setVisibility('hidden');
  let runs = 0;
  pollIn(
    browser.environment,
    () => runs++,
    () => 5_000,
  );
  assert.equal(runs, 1);
  assert.equal(browser.timers.size, 0);
});

void test('stops while hidden and runs once when the page returns', () => {
  const browser = fakeBrowser();
  let runs = 0;
  pollIn(
    browser.environment,
    () => runs++,
    () => 5_000,
  );
  browser.advance(2_000);
  browser.setVisibility('hidden');
  browser.advance(600_000);
  assert.equal(runs, 1);
  assert.equal(browser.timers.size, 0);
  browser.setVisibility('visible');
  assert.equal(runs, 2);
  browser.focus();
  assert.equal(runs, 2, 'focus right after visibility shares the same run');
  browser.advance(5_000);
  assert.equal(runs, 3);
});

void test('returning right after a routine poll still runs at once', () => {
  const browser = fakeBrowser();
  let runs = 0;
  pollIn(
    browser.environment,
    () => runs++,
    () => 60_000,
  );
  browser.advance(60_000);
  assert.equal(runs, 2);
  browser.advance(200);
  browser.setVisibility('hidden');
  browser.advance(300);
  browser.setVisibility('visible');
  assert.equal(runs, 3);
  browser.advance(59_999);
  assert.equal(runs, 3);
  browser.advance(1);
  assert.equal(runs, 4);
});

void test('each separate return to the page runs', () => {
  const browser = fakeBrowser();
  let runs = 0;
  pollIn(
    browser.environment,
    () => runs++,
    () => 60_000,
  );
  browser.advance(1_800);
  browser.setVisibility('hidden');
  browser.advance(200);
  browser.setVisibility('visible');
  assert.equal(runs, 2);
  browser.focus();
  assert.equal(runs, 2, 'focus in the same return shares the run');
  browser.advance(400);
  browser.setVisibility('hidden');
  browser.advance(200);
  browser.setVisibility('visible');
  assert.equal(runs, 3, 'a second return 600 ms later still runs');
});

void test('each separate focus of the frame runs', () => {
  const browser = fakeBrowser();
  let runs = 0;
  pollIn(
    browser.environment,
    () => runs++,
    () => 60_000,
  );
  browser.advance(2_000);
  browser.focus();
  assert.equal(runs, 2);
  browser.advance(300);
  browser.blur();
  browser.advance(300);
  browser.focus();
  assert.equal(runs, 3, 'focus returning 600 ms later still runs');
  browser.focus();
  assert.equal(runs, 3, 'a repeated focus without a blur shares the run');
});

void test('focus runs at once and restarts the wait', () => {
  const browser = fakeBrowser();
  let runs = 0;
  pollIn(
    browser.environment,
    () => runs++,
    () => 60_000,
  );
  browser.advance(10_000);
  browser.focus();
  assert.equal(runs, 2);
  browser.advance(59_999);
  assert.equal(runs, 2);
  browser.advance(1);
  assert.equal(runs, 3);
});

void test('wake shares a run that just started and otherwise runs now', () => {
  const browser = fakeBrowser();
  let runs = 0;
  let delay = 30_000;
  const poller = pollIn(
    browser.environment,
    () => runs++,
    () => delay,
  );
  delay = 5_000;
  poller.wake();
  assert.equal(runs, 1, 'a wake right after the first run waits');
  browser.advance(5_000);
  assert.equal(runs, 2, 'the wake restarted the wait at the new delay');
  browser.advance(2_000);
  poller.wake();
  assert.equal(runs, 3);
  delay = 30_000;
  poller.reschedule();
  browser.advance(29_999);
  assert.equal(runs, 3);
  browser.advance(1);
  assert.equal(runs, 4);
});

void test('stop removes the timer and listeners', () => {
  const browser = fakeBrowser();
  let runs = 0;
  const poller = pollIn(
    browser.environment,
    () => runs++,
    () => 5_000,
  );
  poller.stop();
  browser.advance(600_000);
  browser.setVisibility('hidden');
  browser.setVisibility('visible');
  poller.wake();
  assert.equal(runs, 1);
  assert.equal(browser.timers.size, 0);
  assert.equal(browser.listeners.document.size + browser.listeners.window.size, 0);
});

void test('only the latest run reports a failure, until cancelled', async () => {
  const reported: unknown[] = [];
  const runs = latestRuns((failure) => reported.push(failure));
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const deferred = () => {
    let reject: (reason: unknown) => void = () => undefined;
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, resolve, reject };
  };

  // An older run failing after a newer one succeeded is ignored.
  const older = deferred();
  const newer = deferred();
  runs.run(() => older.promise);
  runs.run(() => newer.promise);
  newer.resolve();
  older.reject(new Error('older'));
  await settle();
  assert.deepEqual(reported, []);

  // A denial on the latest run is reported, whatever else changed meanwhile.
  const denied = deferred();
  runs.run(() => denied.promise);
  denied.reject(new Error('403'));
  await settle();
  assert.equal(reported.length, 1);

  const late = deferred();
  runs.run(() => late.promise);
  runs.cancel();
  late.reject(new Error('after cleanup'));
  await settle();
  assert.equal(reported.length, 1);
});
