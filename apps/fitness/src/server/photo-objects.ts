import { createHash, createHmac, randomUUID } from "node:crypto";

/**
 * Where equipment photos' bytes live. Fitness keeps each photo's name,
 * type and owner in Postgres and its bytes here, under an opaque key.
 */
export interface PhotoObjects {
  /**
   * Names the bucket, so the database can refuse writes and cleanup in any
   * bucket other than the one it holds photos in.
   */
  readonly location: string;
  /**
   * Stores `bytes` under `key`, replacing anything there. The write is
   * authorized only until `putWindowMs` after `reservedAt`, so storage
   * refuses one that starts later, for instance after a stalled process
   * resumes.
   */
  put(
    key: string,
    bytes: Uint8Array,
    contentType: string,
    reservedAt: Date,
  ): Promise<void>;
  /** The bytes under `key`, or null when nothing is stored there. */
  get(key: string): Promise<Uint8Array | null>;
  /** Removes `key`. Removing a key that holds nothing succeeds. */
  remove(key: string): Promise<void>;
}

/** What Fitness says while photo storage isn't configured or can't be reached. */
export const photosUnavailableMessage =
  "Equipment photos are unavailable right now. Try again later.";

/** Thrown when photo storage isn't configured. Its message is safe to show. */
export class PhotosUnavailable extends Error {
  constructor() {
    super(photosUnavailableMessage);
  }
}

/**
 * How long after its reservation a write may start: well inside the hour
 * a reservation keeps its object from cleanup.
 */
export const putWindowMs = 10 * 60 * 1000;

/**
 * A new object key for one upload of the owner's photo: a SHA-256 digest of
 * the owner, the photo ID and a random value, so the key reveals neither,
 * and a retried or concurrent upload never writes over a saved photo.
 */
export function photoObjectKey(owner: string, photoId: string) {
  const digest = createHash("sha256")
    .update(`${owner}\n${photoId}\n${randomUUID()}`)
    .digest("hex");
  return `photos/${digest}`;
}

const sha256Hex = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) =>
  createHmac("sha256", key).update(data).digest();

type Signing = {
  method: string;
  url: URL;
  /** Headers to sign besides `host`, by lowercase name. */
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** `YYYYMMDDTHHMMSSZ` */
  amzDate: string;
};

/**
 * The AWS Signature Version 4 `Authorization` header for a request, signing
 * `host` and every header in `headers`. The URL's path must already be
 * percent-encoded and carry no query.
 */
export function signatureV4({
  method,
  url,
  headers,
  payloadHash,
  region,
  service,
  accessKeyId,
  secretAccessKey,
  amzDate,
}: Signing) {
  const signed = Object.entries({ ...headers, host: url.host })
    .map(([name, value]) => [name.toLowerCase(), value.trim()] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signedHeaders = signed.map(([name]) => name).join(";");
  const canonical = [
    method,
    url.pathname,
    "",
    signed.map(([name, value]) => `${name}:${value}\n`).join(""),
    signedHeaders,
    payloadHash,
  ].join("\n");
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256Hex(canonical),
  ].join("\n");
  const key = hmac(
    hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service),
    "aws4_request",
  );
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

/** RFC 3986 encoding, as Signature Version 4 canonical queries use. */
const encodeQuery = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
const amzDateOf = (date: Date) =>
  date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

type Presigning = Omit<Signing, "headers" | "payloadHash"> & {
  /** Seconds the URL stays valid after `amzDate`. */
  expires: number;
};

/**
 * A Signature Version 4 presigned URL for a request that signs only
 * `host`, valid for `expires` seconds after `amzDate`. Storage refuses it
 * once that time has passed.
 */
export function presignV4({
  method,
  url,
  region,
  service,
  accessKeyId,
  secretAccessKey,
  amzDate,
  expires,
}: Presigning) {
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${region}/${service}/aws4_request`;
  const query: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${accessKeyId}/${scope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expires)],
    ["X-Amz-SignedHeaders", "host"],
  ];
  const canonicalQuery = query
    .map(([name, value]) => `${encodeQuery(name)}=${encodeQuery(value)}`)
    .sort()
    .join("&");
  const canonical = [
    method,
    url.pathname,
    canonicalQuery,
    `host:${url.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const toSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256Hex(canonical),
  ].join("\n");
  const key = hmac(
    hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service),
    "aws4_request",
  );
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  const signed = new URL(url);
  signed.search = `${canonicalQuery}&X-Amz-Signature=${signature}`;
  return signed;
}

type R2Settings = {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Replaces `fetch`, for tests. */
  fetcher?: typeof fetch;
  /** Replaces the clock, for tests. */
  now?: () => Date;
};

/** A request to R2 gives up after this long. */
const requestTimeoutMs = 15_000;

/** A private Cloudflare R2 bucket, through its S3-compatible API. */
export function r2PhotoObjects({
  accountId,
  accessKeyId,
  secretAccessKey,
  bucket,
  fetcher = fetch,
  now = () => new Date(),
}: R2Settings): PhotoObjects {
  const origin = `https://${accountId}.r2.cloudflarestorage.com`;
  const credentials = {
    region: "auto",
    service: "s3",
    accessKeyId,
    secretAccessKey,
  };
  const objectUrl = (key: string) => {
    if (!/^photos\/[0-9a-f]{64}$/.test(key))
      throw new Error("Photo object keys are opaque digests.");
    return new URL(`${origin}/${bucket}/${key}`);
  };
  const request = (url: URL, init: RequestInit) =>
    fetcher(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  async function send(method: "GET" | "DELETE", key: string) {
    const url = objectUrl(key);
    const amzDate = amzDateOf(now());
    const headers: Record<string, string> = {
      "x-amz-content-sha256": sha256Hex(""),
      "x-amz-date": amzDate,
    };
    const authorization = signatureV4({
      method,
      url,
      headers,
      payloadHash: headers["x-amz-content-sha256"] ?? "",
      ...credentials,
      amzDate,
    });
    return request(url, { method, headers: { ...headers, authorization } });
  }
  // Errors name only the operation and status: R2's reply bodies are never
  // passed on.
  const failed = (operation: string, status: number) =>
    new Error(`Photo storage ${operation} answered ${status}.`);
  return {
    location: `r2:${accountId}/${bucket}`,
    async put(key, bytes, contentType, reservedAt) {
      // Signed as of the reservation, so R2 refuses the write once the
      // window has passed, whenever the request is sent.
      const url = presignV4({
        method: "PUT",
        url: objectUrl(key),
        ...credentials,
        amzDate: amzDateOf(reservedAt),
        expires: putWindowMs / 1000,
      });
      const response = await request(url, {
        method: "PUT",
        headers: { "content-type": contentType },
        body: Buffer.from(bytes),
      });
      await response.body?.cancel();
      if (!response.ok) throw failed("PUT", response.status);
    },
    async get(key) {
      const response = await send("GET", key);
      // Only a missing key means the photo is gone; a missing bucket is a
      // configuration failure.
      if (response.status === 404) {
        if ((await response.text()).includes("<Code>NoSuchKey</Code>"))
          return null;
        throw failed("GET", response.status);
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw failed("GET", response.status);
      }
      return new Uint8Array(await response.arrayBuffer());
    },
    async remove(key) {
      const response = await send("DELETE", key);
      await response.body?.cancel();
      // R2 answers 204 whether or not the key held an object, so any
      // other reply, a missing bucket's 404 included, is a failure.
      if (!response.ok) throw failed("DELETE", response.status);
    },
  };
}

let override: { objects: PhotoObjects | null } | undefined;
/**
 * The configured photo storage: the private R2 bucket that
 * FITNESS_R2_ACCOUNT_ID, FITNESS_R2_ACCESS_KEY_ID,
 * FITNESS_R2_SECRET_ACCESS_KEY and FITNESS_PHOTOS_BUCKET name, or null while
 * any of them is unset or malformed. Fitness then refuses uploads and reads
 * of photos stored there with `photosUnavailableMessage`, and serves
 * everything else as usual.
 */
export function photoObjects(): PhotoObjects | null {
  if (override) return override.objects;
  const value = (name: string) => process.env[name]?.trim() ?? "";
  const accountId = value("FITNESS_R2_ACCOUNT_ID");
  const accessKeyId = value("FITNESS_R2_ACCESS_KEY_ID");
  const secretAccessKey = value("FITNESS_R2_SECRET_ACCESS_KEY");
  const bucket = value("FITNESS_PHOTOS_BUCKET");
  if (
    !/^[0-9a-f]{32}$/.test(accountId) ||
    !/^[A-Za-z0-9]+$/.test(accessKeyId) ||
    !secretAccessKey ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)
  )
    return null;
  return r2PhotoObjects({ accountId, accessKeyId, secretAccessKey, bucket });
}

/**
 * Uses `objects` as photo storage, null for none, or with nothing, the
 * configured storage again. Outside tests it throws.
 */
export function setPhotoObjectsForTests(objects?: PhotoObjects | null) {
  if (process.env.NODE_ENV !== "test")
    throw new Error("Only tests can replace photo storage.");
  override = objects === undefined ? undefined : { objects };
}
