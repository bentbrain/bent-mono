import { z } from "zod";

import type { KeyRing } from "../crypto";
import type { SessionGrant } from "../db/session-record";

const commandGrantSchema = z.object({
  clientId: z.string().min(1),
  userId: z.string().min(1),
  userGeneration: z.number().int(),
  connectionId: z.string().min(1),
  connectionGeneration: z.number().int(),
  familyId: z.string().min(1),
  expiresAtEpoch: z.number().int(),
});

/** The session behind a climate request, at one authorization generation. */
export type CommandGrant = z.infer<typeof commandGrantSchema>;

// Outlasts the approval time and the send that follows it.
const commandGrantTtlSeconds = 5 * 60;

export function commandGrantOf(
  session: SessionGrant,
  nowEpoch: number,
): CommandGrant {
  return {
    clientId: session.clientId,
    userId: session.userId,
    userGeneration: session.userGeneration,
    connectionId: session.connectionId,
    connectionGeneration: session.connectionGeneration,
    familyId: session.familyId,
    expiresAtEpoch: nowEpoch + commandGrantTtlSeconds,
  };
}

/**
 * Seals a grant for the signer. The signer cannot read it, and hands it back
 * just before a send to ask whether the access is still active.
 */
export function sealCommandGrant(grant: CommandGrant, keys: KeyRing): string {
  return keys.seal("command-grant", [], JSON.stringify(grant));
}

/** Returns null for anything that is not a current, genuine grant. */
export function openCommandGrant(
  sealed: string,
  keys: KeyRing,
  nowEpoch: number,
): CommandGrant | null {
  try {
    const value: unknown = JSON.parse(keys.open("command-grant", [], sealed));
    const grant = commandGrantSchema.parse(value);
    return grant.expiresAtEpoch > nowEpoch ? grant : null;
  } catch {
    return null;
  }
}
