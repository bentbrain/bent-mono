import assert from "node:assert/strict";
import test from "node:test";

import { loadConfig } from "./config.js";

void test("auto mode remains mock without local Tesla credentials", () => {
  const config = loadConfig({
    TESLA_MODE: "auto",
    TESLA_TOKEN_FILE: "/missing/tokens.json",
  });
  assert.equal(config.mode, "mock");
});

void test("Tesla endpoints use HTTPS, or HTTP on this computer", () => {
  for (const name of ["TESLA_FLEET_API_BASE_URL", "TESLA_TOKEN_ENDPOINT"]) {
    for (const address of [
      "https://tesla.example.test/path",
      "http://127.0.0.1:4443",
      "http://localhost:4443",
      "http://[::1]:4443",
    ])
      assert.doesNotThrow(() => loadConfig({ [name]: address }), address);
    for (const address of [
      "http://tesla.example.test",
      "http://127.0.0.1.example.test",
      "http://localhost@tesla.example.test",
      "file:///tmp/tesla",
    ])
      assert.throws(() => loadConfig({ [name]: address }), /https/, address);
  }
});
