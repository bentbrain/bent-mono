import assert from "node:assert/strict";
import test from "node:test";

import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";

import { redactUrlDetails, urlRedactingSpanProcessor } from "./telemetry";

void test("exported spans keep paths but not queries or VINs", () => {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    spanProcessors: [
      urlRedactingSpanProcessor,
      new SimpleSpanProcessor(exporter),
    ],
  });
  provider
    .getTracer("test")
    .startSpan("GET /auth/tesla/callback?code=one&state=two", {
      attributes: {
        "http.url":
          "https://fleet.example.test/api/1/vehicles/TESTV1N0000000001/vehicle_data",
        "http.target": "/auth/tesla/callback?code=one&state=two",
        "http.route": "/auth/tesla/callback",
        "http.response.status_code": 303,
      },
    })
    .end();
  const [span] = exporter.getFinishedSpans();
  assert.equal(span?.name, "GET /auth/tesla/callback");
  assert.deepEqual(span.attributes, {
    "http.url": "https://fleet.example.test/api/1/vehicles/:vin/vehicle_data",
    "http.target": "/auth/tesla/callback",
    "http.route": "/auth/tesla/callback",
    "http.response.status_code": 303,
  });
});

void test("text without a URL is kept", () => {
  assert.equal(redactUrlDetails("Is Tesla asleep? #1"), "Is Tesla asleep? #1");
});
