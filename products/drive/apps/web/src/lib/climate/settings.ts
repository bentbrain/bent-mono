import { createPrivateKey } from "node:crypto";

import type { KeyObject } from "node:crypto";

/** The separate service on which people approve climate changes. */
export interface ClimateSigner {
  origin: string;
  /** Signs Drive's messages to the signer. It is used for nothing else. */
  signingKey: KeyObject;
}

/**
 * Reads the signer's settings. Anything missing or invalid returns null, and
 * Drive then has no climate changes at all.
 */
export function parseClimateSigner(
  address: string | undefined,
  encodedKey: string | undefined,
  appUrl: string | undefined,
): ClimateSigner | null {
  if (!address?.trim() || !encodedKey?.trim() || !appUrl) {
    return null;
  }
  try {
    const url = new URL(address.trim());
    const isLocal = ["localhost", "127.0.0.1"].includes(url.hostname);
    const signingKey = createPrivateKey({
      key: Buffer.from(encodedKey.trim(), "base64"),
      format: "der",
      type: "pkcs8",
    });
    if (
      (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal)) ||
      url.href !== `${url.origin}/` ||
      url.origin === new URL(appUrl).origin ||
      signingKey.asymmetricKeyType !== "ed25519"
    ) {
      return null;
    }
    return { origin: url.origin, signingKey };
  } catch {
    return null;
  }
}

/** For pages that are rendered during the build, without the app's runtime. */
export function isClimateConfigured(): boolean {
  return (
    parseClimateSigner(
      process.env.CLIMATE_SIGNER_URL,
      process.env.CLIMATE_SIGNER_SIGNING_KEY,
      process.env.APP_URL,
    ) !== null
  );
}
