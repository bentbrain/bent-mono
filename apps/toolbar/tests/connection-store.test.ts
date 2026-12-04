import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createConnectionStore } from '../src/browser/connection-store.js';
import { ConnectionError } from '../src/shared/oauth.js';

const key = 'feedback-embed:project:https://site.example';
const server = 'https://toolbar.example';
const connection = {
  token: 'access-token',
  refreshToken: 'refresh-token',
  clientId: 'client',
  expiresAt: Date.now() + 3_600_000,
};

const storage = () => {
  const items: Record<string, string> = {};
  Object.defineProperties(items, {
    getItem: { value: (name: string) => (Object.hasOwn(items, name) ? items[name] : null) },
    setItem: {
      value: (name: string, value: string) => {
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

// Fakes the browser globals the store uses. While `held` is set, lock requests
// wait until their signal aborts, as they would behind another tab.
const browser = (
  t: TestContext,
  {
    revokeStatus = 200,
    token = (): Promise<Response> => Promise.reject(new Error('Unexpected token request')),
  } = {},
) => {
  const revoked: string[] = [];
  const state = { held: false, revoked };
  const locks = {
    request: async (
      _name: string,
      options: { signal?: AbortSignal },
      callback: () => Promise<unknown>,
    ) => {
      if (!state.held) return callback();
      const signal = options.signal;
      if (!signal) throw new Error('Lock requests need a timeout');
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new Error('Lock request timed out', { cause: signal.reason }));
        });
      });
    },
  };
  const local = storage();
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
    state.revoked.push(init.body.get('token') ?? '');
    return Promise.resolve(new Response(null, { status: revokeStatus }));
  });
  return { state, local, session };
};

void test('sign-out revokes and forgets the shared grant', async (t) => {
  const { state, local, session } = browser(t);
  const store = createConnectionStore(key, server, { lockTimeout: 20 });
  store.start(connection);
  assert.equal(Object.keys(local).length, 1);
  await store.signOut();
  assert.deepEqual(state.revoked, ['refresh-token']);
  assert.deepEqual(Object.keys(local), []);
  assert.deepEqual(Object.keys(session), []);
  assert.equal(store.read(), null);
});

void test('sign-out still revokes and forgets the grant when another tab keeps it locked', async (t) => {
  const { state, local, session } = browser(t);
  const store = createConnectionStore(key, server, { lockTimeout: 20 });
  store.start(connection);
  state.held = true;
  await store.signOut();
  assert.deepEqual(state.revoked, ['refresh-token']);
  assert.deepEqual(Object.keys(local), []);
  assert.deepEqual(Object.keys(session), []);
  // A reload in this tab finds no grant to restore.
  assert.equal(createConnectionStore(key, server).read(), null);
});

void test('a failed revocation is reported once and the grant is still forgotten', async (t) => {
  const { state, local } = browser(t, { revokeStatus: 500 });
  const store = createConnectionStore(key, server, { lockTimeout: 20 });
  store.start(connection);
  await assert.rejects(store.signOut(), /could not be revoked/);
  assert.deepEqual(state.revoked, ['refresh-token']);
  assert.deepEqual(Object.keys(local), []);
});

void test('a refresh that finishes after another tab signs out revokes its new token', async (t) => {
  let respond: () => void = () => undefined;
  const responded = new Promise<void>((resolve) => {
    respond = resolve;
  });
  const { state, local } = browser(t, {
    token: async () => {
      await responded;
      return Response.json({
        access_token: 'rotated-access-token',
        refresh_token: 'rotated-refresh-token',
        expires_in: 3600,
      });
    },
  });
  const store = createConnectionStore(key, server, { lockTimeout: 20 });
  store.start({ ...connection, expiresAt: Date.now() });
  const refreshing = store.current();
  // Another tab signs out and removes the shared record while the refresh runs.
  for (const name of Object.keys(local)) Reflect.deleteProperty(local, name);
  respond();
  await assert.rejects(
    refreshing,
    (failure) => failure instanceof ConnectionError && failure.terminal,
  );
  assert.deepEqual(state.revoked, ['rotated-refresh-token']);
  assert.deepEqual(Object.keys(local), []);
});
