import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { readRequestForm, readRequestText } from "./request-body";

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request("https://drive.example.test/", { method: "POST", body, headers });
const form = { "content-type": "application/x-www-form-urlencoded" };
const failure = (request: Request, maxBytes = 16) =>
  Effect.runPromise(
    readRequestForm(request, maxBytes).pipe(
      Effect.flip,
      Effect.map(({ reason }) => reason),
    ),
  );

void test("bodies are read up to the limit", async () => {
  assert.equal(
    await Effect.runPromise(readRequestText(post("1234"), 4)),
    "1234",
  );
  assert.equal(await failure(post("a=123456789012345", form)), "too_large");
  assert.equal(
    await failure(post("a=1", { ...form, "content-length": "17" })),
    "too_large",
  );
});

void test("forms need the right type and unique field names", async () => {
  assert.deepEqual(
    await Effect.runPromise(readRequestForm(post("a=1&b=2", form), 16)),
    { a: "1", b: "2" },
  );
  assert.equal(await failure(post("a=1&a=2", form)), "unreadable");
  assert.equal(await failure(post("a=1")), "unreadable");
  assert.equal(
    await failure(post(new Uint8Array([0xff, 0xfe]), form)),
    "unreadable",
  );
});
