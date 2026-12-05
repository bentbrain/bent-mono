import { z } from 'zod';
import {
  connectionSchema,
  ConnectionError,
  exchangeConnection,
  revokeConnection,
} from '../shared/oauth.js';

type Connection = z.infer<typeof connectionSchema>;
const recordSchema = z.object({ connection: connectionSchema, expires: z.number() });
const prefix = 'feedback-connection:';
// Sign-out marks a shared grant before forgetting it. Storage writes from other
// tabs can interleave, so a marked grant never counts as signed in again.
const signedOutPrefix = 'feedback-signed-out:';
const lifetime = 8 * 60 * 60_000;

// sessionStorage holds only a pointer. Copied tabs read and rotate the same record under a lock.
// If embedded storage or Web Locks is unavailable, each iframe keeps its own grant in memory.
export function createConnectionStore(
  key: string,
  server: string,
  { lockTimeout = 60_000, retryDelay = 1_000 }: { lockTimeout?: number; retryDelay?: number } = {},
) {
  let memory: Connection | null = null;
  let id: string | null = null;
  let shared = false;
  const browser: { locks?: LockManager } = navigator;
  try {
    if (browser.locks) {
      const probe = `${prefix}${crypto.randomUUID()}`;
      localStorage.setItem(probe, '');
      localStorage.removeItem(probe);
      sessionStorage.setItem(`${key}:probe`, '');
      sessionStorage.removeItem(`${key}:probe`);
      id = sessionStorage.getItem(key);
      shared = true;
      // Old per-tab token copies cannot safely resume after another tab rotates them.
      if (id && !/^[a-f0-9-]{36}$/.test(id)) {
        sessionStorage.removeItem(key);
        id = null;
      }
      for (const name of Object.keys(localStorage)) {
        if (!name.startsWith(prefix)) continue;
        const record = recordSchema.safeParse(JSON.parse(localStorage.getItem(name) ?? 'null'));
        if (!record.success || record.data.expires <= Date.now()) localStorage.removeItem(name);
      }
      for (const name of Object.keys(localStorage)) {
        if (name.startsWith(signedOutPrefix) && !(Number(localStorage.getItem(name)) > Date.now()))
          localStorage.removeItem(name);
      }
    }
  } catch {
    shared = false;
    id = null;
  }
  const marked = () =>
    shared && id !== null && localStorage.getItem(`${signedOutPrefix}${id}`) !== null;
  const stored = (): Connection | null => {
    if (!shared || !id) return memory;
    try {
      const result = recordSchema.safeParse(
        JSON.parse(localStorage.getItem(`${prefix}${id}`) ?? 'null'),
      );
      if (result.success && result.data.expires > Date.now()) return result.data.connection;
      return null;
    } catch {
      return null;
    }
  };
  const read = (): Connection | null => {
    try {
      if (marked()) return null;
    } catch {
      return null;
    }
    return stored();
  };
  const start = (connection: Connection) => {
    memory = connection;
    if (!shared) return;
    try {
      id = crypto.randomUUID();
      localStorage.setItem(
        `${prefix}${id}`,
        JSON.stringify({ connection, expires: Date.now() + lifetime }),
      );
      sessionStorage.setItem(key, id);
    } catch {
      // Never persist a rotating token in a per-tab copy as a storage fallback.
      shared = false;
      id = null;
    }
  };
  const locked = async <T>(operation: () => Promise<T>): Promise<T> =>
    shared && id
      ? navigator.locks.request(
          `${prefix}${id}`,
          { signal: AbortSignal.timeout(lockTimeout) },
          operation,
        )
      : operation();
  // Tries up to three times, so a brief network or server failure doesn't leave
  // a forgotten refresh token valid.
  const revoke = async (connection: Connection) => {
    for (let attempt = 1; attempt < 3; attempt++) {
      try {
        await revokeConnection(server, connection.clientId, connection.refreshToken);
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, retryDelay * attempt));
      }
    }
    await revokeConnection(server, connection.clientId, connection.refreshToken);
  };
  let pending: Promise<Connection> | null = null;
  const current = () => {
    pending ??= locked(async () => {
      const previous = read();
      if (!previous)
        throw new ConnectionError('Your connection expired or was revoked. Sign in again.', true);
      if (previous.expiresAt >= Date.now() + 60_000) return previous;
      const result = await exchangeConnection(server, previous.clientId, {
        refreshToken: previous.refreshToken,
      });
      if (!result.connection) throw new Error('Connection is busy. Try again shortly.');
      const connection = { ...result.connection, user: result.connection.user ?? previous.user };
      if (shared && id) {
        const name = `${prefix}${id}`;
        const record = recordSchema.safeParse(JSON.parse(localStorage.getItem(name) ?? 'null'));
        let kept = record.success && !marked();
        if (record.success && kept) {
          localStorage.setItem(name, JSON.stringify({ ...record.data, connection }));
          // Sign-out marks the grant before reading it. If the mark appeared
          // after this write, sign-out may have read the old token, so this
          // refresh removes and revokes its own.
          if (marked()) {
            localStorage.removeItem(name);
            kept = false;
          }
        }
        if (!kept) {
          // Another tab signed out while this refresh ran. Revoke the new token
          // instead of leaving it valid with no tab holding it.
          try {
            await revoke(connection);
          } catch {
            throw new ConnectionError(
              'You were signed out in another tab, but Feedback could not confirm the connection was revoked. Revoke it in Feedback under Account security, Connected tools and websites.',
              true,
            );
          }
          throw new ConnectionError('Your connection expired or was revoked. Sign in again.', true);
        }
      }
      memory = connection;
      return connection;
    }).finally(() => {
      pending = null;
    });
    return pending;
  };
  const clear = () => {
    memory = null;
    if (shared && id) {
      localStorage.removeItem(`${prefix}${id}`);
      sessionStorage.removeItem(key);
    }
    id = null;
  };
  // Marks and forgets the grant before revoking it. A refresh that finishes in
  // another tab meanwhile sees the mark and revokes its own new token.
  const revokeStored = async () => {
    if (shared && id) {
      try {
        localStorage.setItem(`${signedOutPrefix}${id}`, String(Date.now() + lifetime));
      } catch {
        // Storage is full. Forgetting and revoking the grant below still signs out.
      }
    }
    const connection = stored();
    clear();
    if (connection) await revoke(connection);
  };
  const signOut = async () => {
    await pending?.catch(() => undefined);
    const attempt = { started: false };
    try {
      await locked(() => {
        attempt.started = true;
        return revokeStored();
      });
    } catch (failure) {
      if (attempt.started) throw failure;
      // Another tab kept the grant locked past the timeout. Forget and revoke it
      // anyway, so a reload can't restore it.
      await revokeStored();
    }
  };
  return { read, start, current, signOut, clear };
}
