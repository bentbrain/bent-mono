import type { KeyPurpose, KeyRing } from "../crypto";

/** Everything a code or token grants. Its signature covers all of it. */
export interface SessionGrant {
  clientId: string;
  userId: string;
  userGeneration: number;
  connectionId: string;
  connectionGeneration: number;
  resource: string;
  scopes: string;
  familyId: string;
  expiresAtEpoch: number;
  sessionExpiresAtEpoch: number;
}

type SessionRecordPurpose = Extract<KeyPurpose, `session-${string}`>;

/**
 * Signs a stored code or token. The signing key is kept outside the database,
 * and the generations come from the member and connection rows, so a record
 * stops verifying once either moves to a new generation.
 */
export function signSessionRecord(
  keys: KeyRing,
  purpose: SessionRecordPurpose,
  tokenHash: string,
  grant: SessionGrant,
  details: readonly string[] = [],
): string {
  return keys.sign(purpose, recordFields(tokenHash, grant, details));
}

export function isSessionRecordValid(
  keys: KeyRing,
  purpose: SessionRecordPurpose,
  tokenHash: string,
  grant: SessionGrant,
  signature: string | null,
  details: readonly string[] = [],
): boolean {
  return keys.verify(
    purpose,
    recordFields(tokenHash, grant, details),
    signature,
  );
}

function recordFields(
  tokenHash: string,
  grant: SessionGrant,
  details: readonly string[],
) {
  return [
    tokenHash,
    grant.clientId,
    grant.userId,
    grant.userGeneration,
    grant.connectionId,
    grant.connectionGeneration,
    grant.resource,
    grant.scopes,
    grant.familyId,
    grant.expiresAtEpoch,
    grant.sessionExpiresAtEpoch,
    ...details,
  ];
}
