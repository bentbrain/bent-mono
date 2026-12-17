import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

import type * as R2Storage from "../src/server/storage/r2";

type StoredObject = { contentType: string; size: number };

const objects = new Map<string, StoredObject>();
const headRequests: string[] = [];

const server = createServer((request: IncomingMessage, response) => {
  const path = decodeURIComponent(
    new URL(request.url ?? "/", "http://r2.test").pathname,
  );
  headRequests.push(`${request.method ?? ""} ${path}`);
  const object = objects.get(path.replace(/^\/collage-bucket\//, ""));
  if (request.method !== "HEAD" || !object) {
    response.writeHead(404).end();
    return;
  }
  response
    .writeHead(200, {
      "content-type": object.contentType,
      "content-length": String(object.size),
    })
    .end();
});

const PUBLIC_URL = "https://media.collage.example/";
const VALID_KEY = `collages/${"a".repeat(32)}.jpg`;

let storage: typeof R2Storage;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address: AddressInfo | string | null = server.address();
  if (!address || typeof address === "string") {
    throw new Error("The R2 test server has no port.");
  }
  Object.assign(process.env, {
    SKIP_ENV_VALIDATION: "1",
    R2_BUCKET: "collage-bucket",
    R2_ENDPOINT: `http://127.0.0.1:${address.port}`,
    R2_PUBLIC_URL: PUBLIC_URL,
    R2_ACCESS_KEY_ID: "test-access-key",
    R2_SECRET_ACCESS_KEY: "test-secret-key",
  });
  storage = await import("../src/server/storage/r2");
});

after(() => {
  server.close();
});

await describe("collage render uploads", async () => {
  await it("issues an upload target that later verifies", async () => {
    const target = await storage.createCollageRenderUpload();

    assert.equal(target.provider, "r2");
    assert.equal(target.contentType, "image/jpeg");
    assert.equal(target.maxBytes, 4 * 1024 * 1024);
    assert.equal(target.publicUrl, `${PUBLIC_URL}${target.key}`);
    const uploadUrl = new URL(target.uploadUrl);
    assert.equal(uploadUrl.pathname, `/collage-bucket/${target.key}`);
    assert.ok(uploadUrl.searchParams.has("X-Amz-Signature"));
    assert.equal(uploadUrl.searchParams.get("X-Amz-Expires"), "300");

    objects.set(target.key, { contentType: "image/jpeg", size: 2048 });
    assert.deepEqual(
      await storage.verifyCollageRenderUpload(target.publicUrl),
      { key: target.key, size: 2048 },
    );
  });

  await it("rejects images outside the configured R2 domain before contacting storage", async () => {
    objects.set(VALID_KEY, { contentType: "image/jpeg", size: 10 });
    headRequests.length = 0;

    for (const imageUrl of [
      `https://elsewhere.example/${VALID_KEY}`,
      `http://media.collage.example/${VALID_KEY}`,
      `https://media.collage.example:8443/${VALID_KEY}`,
    ]) {
      await assert.rejects(
        storage.verifyCollageRenderUpload(imageUrl),
        /does not use the configured R2 domain/,
      );
    }
    assert.deepEqual(headRequests, []);
  });

  await it("accepts only generated collage object keys", async () => {
    headRequests.length = 0;

    for (const key of [
      "media/photo.jpg",
      `collages/${"a".repeat(31)}.jpg`,
      `collages/${"A".repeat(32)}.jpg`,
      `collages/${"a".repeat(32)}.png`,
      `collages/nested/${"a".repeat(32)}.jpg`,
      `collages%2F..%2Fmedia%2F${"a".repeat(32)}.jpg`,
    ]) {
      await assert.rejects(
        storage.verifyCollageRenderUpload(`${PUBLIC_URL}${key}`),
        /invalid R2 object key/,
      );
    }
    assert.deepEqual(headRequests, []);
  });

  await it("rejects uploads that are missing, not JPEG, empty or over 4 MB", async () => {
    const cases: [string, StoredObject | undefined, RegExp][] = [
      ["b", undefined, /NotFound/],
      ["c", { contentType: "image/png", size: 10 }, /not a JPEG image/],
      ["d", { contentType: "image/jpeg", size: 0 }, /empty/],
      [
        "e",
        { contentType: "image/jpeg", size: 4 * 1024 * 1024 + 1 },
        /exceeds the 4 MB limit/,
      ],
    ];

    for (const [letter, object, error] of cases) {
      const key = `collages/${letter.repeat(32)}.jpg`;
      if (object) objects.set(key, object);
      await assert.rejects(
        storage.verifyCollageRenderUpload(`${PUBLIC_URL}${key}`),
        error,
      );
    }

    const limitKey = `collages/${"f".repeat(32)}.jpg`;
    objects.set(limitKey, {
      contentType: "image/jpeg",
      size: 4 * 1024 * 1024,
    });
    assert.deepEqual(
      await storage.verifyCollageRenderUpload(`${PUBLIC_URL}${limitKey}`),
      { key: limitKey, size: 4 * 1024 * 1024 },
    );
  });
});
