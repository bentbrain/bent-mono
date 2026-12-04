import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pollIn, type PollingEnvironment } from '../src/browser/polling.js';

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
  return { environment, advance, setVisibility, focus, timers, listeners };
}

void test('polls at the current delay while the page is visible', () => {
  const browser = fakeBrowser();
  let runs = 0;
  let delay = 30_000;
  pollIn(
    browser.environment,
    () => runs++,
    () => delay,
  );
  browser.advance(29_999);
  assert.equal(runs, 0);
  browser.advance(1);
  assert.equal(runs, 1);
  delay = 5_000;
  browser.advance(30_000);
  assert.equal(runs, 2);
  browser.advance(5_000);
  assert.equal(runs, 3);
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
  assert.equal(runs, 0);
  assert.equal(browser.timers.size, 0);
  browser.setVisibility('visible');
  assert.equal(runs, 1);
  browser.focus();
  assert.equal(runs, 1, 'focus right after visibility shares the same run');
  browser.advance(5_000);
  assert.equal(runs, 2);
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
  assert.equal(runs, 1);
  browser.advance(59_999);
  assert.equal(runs, 1);
  browser.advance(1);
  assert.equal(runs, 2);
});

void test('wake, reschedule and stop', () => {
  const browser = fakeBrowser();
  let runs = 0;
  let delay = 30_000;
  const poller = pollIn(
    browser.environment,
    () => runs++,
    () => delay,
  );
  poller.wake();
  assert.equal(runs, 1, 'the caller’s first run does not delay a wake');
  poller.wake();
  assert.equal(runs, 1, 'a second wake within a second shares the run');
  browser.advance(10_000);
  delay = 5_000;
  poller.reschedule();
  browser.advance(5_000);
  assert.equal(runs, 2);
  browser.advance(2_000);
  poller.wake();
  assert.equal(runs, 3);
  poller.stop();
  browser.advance(600_000);
  browser.setVisibility('visible');
  assert.equal(runs, 3);
  assert.equal(browser.timers.size, 0);
  assert.equal(browser.listeners.document.size + browser.listeners.window.size, 0);
});
