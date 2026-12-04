import { createHash } from "node:crypto";
import { afterEach, expect, test } from "bun:test";
import {
  photoObjectKey,
  photoObjects,
  presignV4,
  r2PhotoObjects,
  signatureV4,
} from "../src/server/photo-objects";

const environment = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env))
    if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
});

test("signs requests as AWS Signature Version 4 does", () => {
  // The GET Object example in Amazon S3's Signature Version 4 reference.
  const empty =
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  expect(
    signatureV4({
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      headers: {
        range: "bytes=0-9",
        "x-amz-content-sha256": empty,
        "x-amz-date": "20130524T000000Z",
      },
      payloadHash: empty,
      region: "us-east-1",
      service: "s3",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      amzDate: "20130524T000000Z",
    }),
  ).toBe(
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  );
});

test("presigns requests as AWS Signature Version 4 does", () => {
  // The presigned URL example in Amazon S3's Signature Version 4 reference.
  expect(
    presignV4({
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      region: "us-east-1",
      service: "s3",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      amzDate: "20130524T000000Z",
      expires: 86400,
    }).href,
  ).toBe(
    "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
  );
});

test("object keys are opaque and new for each upload", () => {
  const owner = "user_synthetic_owner";
  const id = crypto.randomUUID();
  const key = photoObjectKey(owner, id);
  expect(key).toMatch(/^photos\/[0-9a-f]{64}$/);
  expect(key).not.toContain(owner);
  expect(key).not.toContain(id);
  expect(photoObjectKey(owner, id)).not.toBe(key);
});

const accountId = "0123456789abcdef0123456789abcdef";
function recorder(replies: Response[]) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: URL | string, init: RequestInit = {}) => {
    requests.push({ url: String(url), init });
    const reply = replies.shift();
    if (!reply) throw new Error("No reply left.");
    return reply;
  }) as typeof fetch;
  const store = r2PhotoObjects({
    accountId,
    accessKeyId: "SYNTHETICACCESSKEY",
    secretAccessKey: "synthetic-secret",
    bucket: "fitness-photos-test",
    fetcher,
    now: () => new Date("2026-12-01T02:03:04.567Z"),
  });
  return { requests, store };
}
const header = (init: RequestInit, name: string) =>
  new Headers(init.headers).get(name);

test("the R2 store signs path-style requests to the account's endpoint", async () => {
  const key = photoObjectKey("user_synthetic", crypto.randomUUID());
  const bytes = new Uint8Array([137, 80, 78, 71]);
  const { requests, store } = recorder([
    new Response(null, { status: 200 }),
    new Response(bytes, { status: 200 }),
    new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 }),
    new Response(null, { status: 204 }),
    new Response(null, { status: 204 }),
  ]);
  const reservedAt = new Date("2026-12-01T01:58:00.123Z");
  await store.put(key, bytes, "image/png", reservedAt);
  expect(await store.get(key)).toEqual(bytes);
  expect(await store.get(key)).toBeNull();
  await store.remove(key);
  // R2 answers 204 for a key that holds nothing.
  await store.remove(key);
  expect(requests.map((r) => r.init.method)).toEqual([
    "PUT",
    "GET",
    "GET",
    "DELETE",
    "DELETE",
  ]);
  const [put, get] = requests;
  if (!put || !get) throw new Error("Missing requests.");
  // The write is presigned as of its reservation, valid for 10 minutes.
  const putUrl = new URL(put.url);
  expect(putUrl.origin + putUrl.pathname).toBe(
    `https://${accountId}.r2.cloudflarestorage.com/fitness-photos-test/${key}`,
  );
  expect(Object.fromEntries(putUrl.searchParams)).toEqual({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": "SYNTHETICACCESSKEY/20261201/auto/s3/aws4_request",
    "X-Amz-Date": "20261201T015800Z",
    "X-Amz-Expires": "600",
    "X-Amz-SignedHeaders": "host",
    "X-Amz-Signature": expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  expect(header(put.init, "content-type")).toBe("image/png");
  expect(header(put.init, "authorization")).toBeNull();
  expect(get.url).toBe(
    `https://${accountId}.r2.cloudflarestorage.com/fitness-photos-test/${key}`,
  );
  expect(header(get.init, "x-amz-date")).toBe("20261201T020304Z");
  expect(header(get.init, "x-amz-content-sha256")).toBe(
    createHash("sha256").update("").digest("hex"),
  );
  expect(header(get.init, "authorization")).toMatch(
    /^AWS4-HMAC-SHA256 Credential=SYNTHETICACCESSKEY\/20261201\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
  );
  expect(store.location).toBe(`r2:${accountId}/fitness-photos-test`);
  expect(put.init.redirect).toBe("manual");
});

test("the R2 store reports failures without R2's reply", async () => {
  const key = photoObjectKey("user_synthetic", crypto.randomUUID());
  const { store } = recorder([
    new Response("<Error>AccessDenied for synthetic-detail</Error>", {
      status: 403,
    }),
    new Response("synthetic-detail", { status: 500 }),
    new Response("synthetic-detail", { status: 500 }),
    new Response("<Error><Code>NoSuchBucket</Code></Error>", { status: 404 }),
    new Response("<Error><Code>NoSuchBucket</Code></Error>", { status: 404 }),
  ]);
  const put = store.put(key, new Uint8Array([1]), "image/png", new Date());
  await expect(put).rejects.toThrow("Photo storage PUT answered 403.");
  await expect(store.get(key)).rejects.toThrow(
    "Photo storage GET answered 500.",
  );
  await expect(store.remove(key)).rejects.toThrow(
    "Photo storage DELETE answered 500.",
  );
  // A missing bucket is a failure, never a missing or removed photo.
  await expect(store.get(key)).rejects.toThrow(
    "Photo storage GET answered 404.",
  );
  await expect(store.remove(key)).rejects.toThrow(
    "Photo storage DELETE answered 404.",
  );
  await expect(store.get("user_synthetic/photo.png")).rejects.toThrow(
    "Photo object keys are opaque digests.",
  );
});

test("photo storage is configured only when every setting is valid", () => {
  const settings = {
    FITNESS_R2_ACCOUNT_ID: accountId,
    FITNESS_R2_ACCESS_KEY_ID: "SYNTHETICACCESSKEY",
    FITNESS_R2_SECRET_ACCESS_KEY: "synthetic-secret",
    FITNESS_PHOTOS_BUCKET: "fitness-photos-test",
  };
  for (const name of Object.keys(settings)) delete process.env[name];
  expect(photoObjects()).toBeNull();
  Object.assign(process.env, settings);
  expect(photoObjects()).not.toBeNull();
  for (const [name, value] of Object.entries({
    FITNESS_R2_ACCOUNT_ID: "not-an-account",
    FITNESS_R2_ACCESS_KEY_ID: "",
    FITNESS_R2_SECRET_ACCESS_KEY: " ",
    FITNESS_PHOTOS_BUCKET: "Fitness_Photos",
  })) {
    Object.assign(process.env, settings, { [name]: value });
    expect(photoObjects()).toBeNull();
  }
});
