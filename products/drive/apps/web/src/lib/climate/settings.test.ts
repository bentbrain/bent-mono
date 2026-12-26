import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";

import { parseClimateSigner } from "./settings";

const appUrl = "https://drive.example.test";
const address = "https://signer.example.test";

const encode = (key: ReturnType<typeof generateKeyPairSync>["privateKey"]) =>
  key.export({ format: "der", type: "pkcs8" }).toString("base64");
const key = encode(generateKeyPairSync("ed25519").privateKey);

void test("complete settings name the signer", () => {
  for (const [url, origin] of [
    [address, address],
    [` ${address}/\n`, address],
    ["http://localhost:8080", "http://localhost:8080"],
  ] as const) {
    const signer = parseClimateSigner(url, `${key}\n`, appUrl);
    assert.equal(signer?.origin, origin);
    assert.equal(signer.signingKey.asymmetricKeyType, "ed25519");
  }
});

void test("missing or unsafe settings leave climate changes out", () => {
  const otherKey = encode(
    generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
  );
  const cases: [string | undefined, string | undefined, string | undefined][] =
    [
      [undefined, undefined, appUrl],
      ["", "", appUrl],
      [address, undefined, appUrl],
      [undefined, key, appUrl],
      [address, key, undefined],
      [address, "not a key", appUrl],
      [address, otherKey, appUrl],
      ["signer.example.test", key, appUrl],
      ["http://signer.example.test", key, appUrl],
      [`${address}/path`, key, appUrl],
      [`${address}/?query`, key, appUrl],
      ["https://user@signer.example.test", key, appUrl],
      [appUrl, key, appUrl],
    ];
  for (const [url, signingKey, app] of cases) {
    assert.equal(parseClimateSigner(url, signingKey, app), null, url);
  }
});
