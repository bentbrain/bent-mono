import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const encryptionAlgorithm = "aes-256-gcm";
const ivLength = 12;
const authTagLength = 16;

export function randomToken(prefix: string): string {
  return `${prefix}${randomBytes(32).toString("base64url")}`;
}

export function hashToken(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function verifyPkce(
  verifier: string,
  expectedChallenge: string,
): boolean {
  const actual = Buffer.from(pkceChallenge(verifier));
  const expected = Buffer.from(expectedChallenge);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function keyedDigest(
  value: string,
  encodedKey: string,
  purpose: string,
): string {
  const subkey = Buffer.from(
    hkdfSync("sha256", decodeEncryptionKey(encodedKey), "", purpose, 32),
  );
  return createHmac("sha256", subkey).update(value).digest("base64url");
}

export function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return (
    leftBytes.length === rightBytes.length &&
    timingSafeEqual(leftBytes, rightBytes)
  );
}

/**
 * Identifies a value in logs and traces without revealing it. The key keeps
 * short, guessable values such as VINs from being recovered by hashing guesses.
 */
export function fingerprint(
  kind: "github-account" | "vehicle",
  value: string,
  encodedKey: string,
): string {
  return keyedDigest(
    value,
    encodedKey,
    `bent-drive/fingerprint/${kind}/v1`,
  ).slice(0, 16);
}

/**
 * Encrypts a value. `purpose` is authenticated with the ciphertext, so a value
 * sealed for one purpose does not open as another.
 */
export function seal(
  plaintext: string,
  encodedKey: string,
  purpose = "",
): string {
  const key = decodeEncryptionKey(encodedKey);
  const iv = randomBytes(ivLength);
  const cipher = createCipheriv(encryptionAlgorithm, key, iv, {
    authTagLength,
  });
  cipher.setAAD(Buffer.from(purpose));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext]
    .map((part) => part.toString("base64url"))
    .join(".");
}

export function open(
  sealedValue: string,
  encodedKey: string,
  purpose = "",
): string {
  const parts = sealedValue.split(".");
  if (parts.length !== 3) {
    throw new Error("Encrypted value has an invalid format.");
  }
  const [encodedIv, encodedTag, encodedCiphertext] = parts;
  if (!encodedIv || !encodedTag || !encodedCiphertext) {
    throw new Error("Encrypted value is incomplete.");
  }

  const iv = Buffer.from(encodedIv, "base64url");
  const tag = Buffer.from(encodedTag, "base64url");
  if (iv.length !== ivLength || tag.length !== authTagLength) {
    throw new Error("Encrypted value has an invalid format.");
  }
  const decipher = createDecipheriv(
    encryptionAlgorithm,
    decodeEncryptionKey(encodedKey),
    iv,
    { authTagLength },
  );
  decipher.setAAD(Buffer.from(purpose));
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(Buffer.from(encodedCiphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

function decodeEncryptionKey(encodedKey: string): Buffer {
  const key = Buffer.from(encodedKey, "base64url");
  if (key.length !== 32) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY must be a base64url-encoded 32-byte key.",
    );
  }
  return key;
}
