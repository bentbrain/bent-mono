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
const formatVersion = "v2";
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
  return constantTimeEqual(pkceChallenge(verifier), expectedChallenge);
}

export function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return (
    leftBytes.length === rightBytes.length &&
    timingSafeEqual(leftBytes, rightBytes)
  );
}

/** What a sealed or signed value is for. Each purpose has its own subkey. */
export type KeyPurpose =
  | "command-grant"
  | "consent-csrf"
  | "consent-ticket"
  | "session-access-token"
  | "session-authorization-code"
  | "session-refresh-token"
  | "tesla-access-token"
  | "tesla-refresh-token"
  | "tesla-sign-in-state";

type RecordFields = readonly (string | number)[];

/**
 * The encryption keys from Drive's settings. The current key seals and signs
 * new values. Previous keys still open and verify older ones, so a key can be
 * replaced without signing anyone out.
 *
 * Every value names its key and is bound to its purpose and to `context`, the
 * record it belongs to. It does not open or verify anywhere else.
 */
export class KeyRing {
  readonly #currentId: string;
  readonly #keys: ReadonlyMap<string, Buffer>;

  constructor(encodedCurrentKey: string, encodedPreviousKeys: string[] = []) {
    const current = decodeKey(encodedCurrentKey);
    this.#currentId = keyId(current);
    this.#keys = new Map(
      [current, ...encodedPreviousKeys.map(decodeKey)].map((key) => [
        keyId(key),
        key,
      ]),
    );
  }

  seal(purpose: KeyPurpose, context: RecordFields, plaintext: string): string {
    const id = this.#currentId;
    const iv = randomBytes(ivLength);
    const cipher = createCipheriv(
      encryptionAlgorithm,
      this.#subkey(id, `encrypt/${purpose}`),
      iv,
      { authTagLength },
    );
    cipher.setAAD(encodeFields([formatVersion, id, purpose, ...context]));
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    return [
      formatVersion,
      id,
      ...[iv, cipher.getAuthTag(), ciphertext].map((part) =>
        part.toString("base64url"),
      ),
    ].join(".");
  }

  open(purpose: KeyPurpose, context: RecordFields, sealed: string): string {
    const [version, id, ivPart, tagPart, ciphertextPart, ...rest] =
      sealed.split(".");
    const iv = Buffer.from(ivPart ?? "", "base64url");
    const tag = Buffer.from(tagPart ?? "", "base64url");
    if (
      version !== formatVersion ||
      !id ||
      !ciphertextPart ||
      rest.length > 0 ||
      iv.length !== ivLength ||
      tag.length !== authTagLength
    ) {
      throw new Error("Encrypted value has an invalid format.");
    }
    const decipher = createDecipheriv(
      encryptionAlgorithm,
      this.#subkey(id, `encrypt/${purpose}`),
      iv,
      { authTagLength },
    );
    decipher.setAAD(encodeFields([formatVersion, id, purpose, ...context]));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextPart, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  }

  sign(purpose: KeyPurpose, context: RecordFields): string {
    return this.#signWith(this.#currentId, purpose, context);
  }

  verify(
    purpose: KeyPurpose,
    context: RecordFields,
    signature: string | null,
  ): boolean {
    const id = signature?.split(".")[1] ?? "";
    return (
      signature !== null &&
      this.#keys.has(id) &&
      constantTimeEqual(signature, this.#signWith(id, purpose, context))
    );
  }

  /**
   * Identifies a value in logs, traces and rate limits without revealing it.
   * The key keeps short, guessable values such as VINs from being recovered by
   * hashing guesses.
   */
  fingerprint(
    kind: "climate-request" | "github-account" | "ip-address" | "vehicle",
    value: string,
  ): string {
    return createHmac("sha256", this.#subkey(this.#currentId, `log/${kind}`))
      .update(value)
      .digest("base64url")
      .slice(0, 16);
  }

  #signWith(id: string, purpose: KeyPurpose, context: RecordFields): string {
    const digest = createHmac("sha256", this.#subkey(id, `sign/${purpose}`))
      .update(encodeFields([formatVersion, id, purpose, ...context]))
      .digest("base64url");
    return [formatVersion, id, digest].join(".");
  }

  #subkey(id: string, use: string): Buffer {
    const key = this.#keys.get(id);
    if (!key) {
      throw new Error("The value was protected with an unknown key.");
    }
    return deriveKey(key, use, 32);
  }
}

// JSON keeps the boundaries between fields, so two different records never
// encode to the same bytes.
function encodeFields(fields: RecordFields): Buffer {
  return Buffer.from(JSON.stringify(fields));
}

function deriveKey(key: Buffer, use: string, length: number): Buffer {
  return Buffer.from(
    hkdfSync("sha256", key, "", `bent-drive/v2/${use}`, length),
  );
}

function keyId(key: Buffer): string {
  return deriveKey(key, "key-id", 6).toString("base64url");
}

function decodeKey(encodedKey: string): Buffer {
  const key = Buffer.from(encodedKey, "base64url");
  if (key.length !== 32) {
    throw new Error("Encryption keys must be base64url-encoded 32-byte keys.");
  }
  return key;
}
