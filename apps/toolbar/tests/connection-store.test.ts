import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createConnectionStore } from '../src/browser/connection-store.js';
import { ConnectionError } from '../src/shared/oauth.js';

const key = 'feedback-embed:project:https://site.example';
const server = 'https://toolbar.example';
const options = { lockTimeout: 20, retryDelay: 1 };
const connection = {
  token: 'access-token',
  refreshToken: 'refresh-token',
  clientId: 'client',
  expiresAt: Date.now() + 3_600_000,
};

// `beforeSet` lets a test interleave another tab's storage writes with this one.
const storage = (hooks: { beforeSet?: (name: string) => void } = {}) => {
  const items: Record<string, string> = {};
  Object.defineProperties(items, {
    getItem: { value: (name: string) => (Object.hasOwn(items, name) ? items[name] : null) },
    setItem: {
      value: (name: string, value: string) => {
        hooks.beforeSet?.(name);
        items[name] = value;
      },
    },
    removeItem: {
      value: (name: string) => {
        Reflect.deleteProperty(items, name);
      },
    },
  });
  return items;
};

const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

// One exclusive Web Lock shared by every store in the test, like copied tabs.
// A waiting request gives up when its signal aborts.
const lockManager = () => {
  let busy = false;
  const waiters: (() => void)[] = [];
  return {
    request: async (
      _name: string,
      options: { signal?: AbortSignal },
      callback: () => Promise<unknown>,
    ) => {
      if (busy) {
        await new Promise<void>((resolve, reject) => {
          waiters.push(resolve);
          options.signal?.addEventListener('abort', () => {
            const index = waiters.indexOf(resolve);
            if (index !== -1) waiters.splice(index, 1);
            reject(new Error('Lock request timed out', { cause: options.signal?.reason }));
          });
        });
      }
      busy = true;
      try {
        return await callback();
      } finally {
        const next = waiters.shift();
        if (next) next();
        else busy = false;
      }
    },
  };
};

// Fakes the browser globals the store uses and records each revoked refresh token.
const browser = (
  t: TestContext,
  {
    revoke = (): Promise<Response> => Promise.resolve(new Response(null, { status: 200 })),
    token = (): Promise<Response> => Promise.reject(new Error('Unexpected token request')),
  } = {},
) => {
  const revoked: string[] = [];
  const locks = lockManager();
  const hooks: { beforeSet?: (name: string) => void } = {};
  const local = storage(hooks);
  const session = storage();
  for (const [name, value] of Object.entries({
    navigator: { locks },
    localStorage: local,
    sessionStorage: session,
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    if (url === `${server}/api/auth/oauth2/token`) return token();
    assert.equal(url, `${server}/api/auth/oauth2/revoke`);
    assert.ok(init.body instanceof URLSearchParams);
    revoked.push(init.body.get('token') ?? '');
    return revoke();
  });
  // Holds the shared lock, as a frozen tab would, until the returned function runs.
  const holdLock = () => {
    const held = deferred();
    void locks.request('held', {}, () => held.promise);
    return held.resolve;
  };
  return { revoked, local, session, holdLock, hooks };
};

// Saved grants, leaving out the signed-out marks that sign-out keeps.
const grants = (local: Record<string, string>) =>
  Object.keys(local).filter((name) => name.startsWith('feedback-connection:'));

const rotated = () =>
  Response.json({
    access_token: 'rotated-access-token',
    refresh_token: 'rotated-refresh-token',
    expires_in: 3600,
  });

void test('sign-out revokes and forgets the shared grant', async (t) => {
  const { revoked, local, session } = browser(t);
  const store = createConnectionStore(key, server, options);
  store.start(connection);
  assert.equal(grants(local).length, 1);
  await store.signOut();
  assert.deepEqual(revoked, ['refresh-token']);
  assert.deepEqual(grants(local), []);
  assert.deepEqual(Object.keys(session), []);
  assert.equal(store.read(), null);
});

void test('sign-out still revokes and forgets the grant when another tab keeps it locked', async (t) => {
  const { revoked, local, session, holdLock } = browser(t);
  const store = createConnectionStore(key, server, options);
  store.start(connection);
  t.after(holdLock());
  await store.signOut();
  assert.deepEqual(revoked, ['refresh-token']);
  assert.deepEqual(grants(local), []);
  assert.deepEqual(Object.keys(session), []);
  // A reload in this tab finds no grant to restore.
  assert.equal(createConnectionStore(key, server).read(), null);
});

void test('a failed revocation is retried, reported and the grant still forgotten', async (t) => {
  const { revoked, local } = browser(t, {
    revoke: () => Promise.resolve(new Response(null, { status: 503 })),
  });
  const store = createConnectionStore(key, server, options);
  store.start(connection);
  await assert.rejects(store.signOut(), /could not be revoked/);
  assert.deepEqual(revoked, ['refresh-token', 'refresh-token', 'refresh-token']);
  assert.deepEqual(grants(local), []);
});

void test('a brief revocation failure is retried', async (t) => {
  let failures = 1;
  const { revoked } = browser(t, {
    revoke: () => Promise.resolve(new Response(null, { status: failures-- > 0 ? 503 : 200 })),
  });
  const store = createConnectionStore(key, server, options);
  store.start(connection);
  await store.signOut();
  assert.deepEqual(revoked, ['refresh-token', 'refresh-token']);
});

void test('a refresh that finishes during a lockless sign-out revokes its new token', async (t) => {
  const exchanged = deferred();
  const revoking = deferred();
  const { revoked, local } = browser(t, {
    token: async () => {
      await exchanged.promise;
      return rotated();
    },
    // Sign-out's revocation stays open until the other tab's refresh settles.
    revoke: async () => {
      await revoking.promise;
      return new Response(null, { status: 200 });
    },
  });
  const refreshingTab = createConnectionStore(key, server, options);
  refreshingTab.start({ ...connection, expiresAt: Date.now() });
  // A copied tab shares the same record and lock.
  const signingOutTab = createConnectionStore(key, server, options);
  const refreshing = refreshingTab.current();
  const signingOut = signingOutTab.signOut();
  // Sign-out times out waiting for the lock, forgets the record and starts revoking.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(grants(local), []);
  exchanged.resolve();
  const settled = refreshing.then(
    () => 'stored',
    (failure: unknown) => failure,
  );
  // Let the refresh finish while sign-out's request is still open.
  await new Promise((resolve) => setTimeout(resolve, 20));
  revoking.resolve();
  const outcome = await settled;
  assert.ok(outcome instanceof ConnectionError && outcome.terminal, String(outcome));
  await signingOut;
  assert.deepEqual(revoked.toSorted(), ['refresh-token', 'rotated-refresh-token']);
  assert.deepEqual(grants(local), []);
});

void test('a refresh that cannot revoke its new token after sign-out reports it', async (t) => {
  const exchanged = deferred();
  const { revoked, local } = browser(t, {
    token: async () => {
      await exchanged.promise;
      return rotated();
    },
    revoke: () => Promise.resolve(new Response(null, { status: 503 })),
  });
  const store = createConnectionStore(key, server, options);
  store.start({ ...connection, expiresAt: Date.now() });
  const refreshing = store.current();
  // Another tab signs out and removes the shared record while the refresh runs.
  for (const name of grants(local)) Reflect.deleteProperty(local, name);
  exchanged.resolve();
  await assert.rejects(
    refreshing,
    (failure) =>
      failure instanceof ConnectionError &&
      failure.terminal &&
      failure.message.includes('could not confirm the connection was revoked'),
  );
  assert.deepEqual(revoked, [
    'rotated-refresh-token',
    'rotated-refresh-token',
    'rotated-refresh-token',
  ]);
});

void test('a refresh that writes its token just after another tab signs out removes and revokes it', async (t) => {
  const exchanged = deferred();
  const { revoked, local, session, hooks } = browser(t, {
    token: async () => {
      await exchanged.promise;
      return rotated();
    },
  });
  const store = createConnectionStore(key, server, options);
  store.start({ ...connection, expiresAt: Date.now() });
  const refreshing = store.current();
  // The refresh has read the saved grant. Another tab's sign-out marks and
  // forgets it just before the refresh's write lands.
  let interleaved = false;
  hooks.beforeSet = (name) => {
    if (interleaved || !name.startsWith('feedback-connection:')) return;
    interleaved = true;
    const id = session[key];
    local[`feedback-signed-out:${id}`] = String(Date.now() + 60_000);
    Reflect.deleteProperty(local, `feedback-connection:${id}`);
  };
  exchanged.resolve();
  await assert.rejects(
    refreshing,
    (failure) => failure instanceof ConnectionError && failure.terminal,
  );
  assert.ok(interleaved);
  assert.deepEqual(revoked, ['rotated-refresh-token']);
  assert.deepEqual(grants(local), []);
  // Reloading this tab, which still has its session pointer, restores nothing.
  assert.equal(Object.keys(session).length, 1);
  assert.equal(createConnectionStore(key, server).read(), null);
});

void test('sign-out still revokes and forgets the grant when storage is full', async (t) => {
  const { revoked, local, hooks } = browser(t);
  const store = createConnectionStore(key, server, options);
  store.start(connection);
  hooks.beforeSet = (name) => {
    if (name.startsWith('feedback-signed-out:')) throw new Error('Storage quota exceeded');
  };
  await store.signOut();
  assert.deepEqual(revoked, ['refresh-token']);
  assert.deepEqual(Object.keys(local), []);
  assert.equal(createConnectionStore(key, server).read(), null);
});
