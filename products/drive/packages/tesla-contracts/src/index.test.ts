import assert from "node:assert/strict";
import test from "node:test";

import {
  displayNameSchema,
  normalizeChargingState,
  normalizeVehicleState,
  vehicleDisplayName,
  vehicleStatusSchema,
  vinSchema,
} from "./index.js";

const vin = "TESTV1N0000000001";

void test("unknown Fleet API vehicle states normalize safely", () => {
  assert.equal(normalizeVehicleState("online"), "online");
  assert.equal(normalizeVehicleState("unexpected"), "unknown");
  assert.equal(normalizeVehicleState(undefined), "unknown");
});

void test("the shared vehicle contract validates VIN and status boundaries", () => {
  assert.equal(vinSchema.safeParse(vin).success, true);
  for (const value of ["short", `${vin}0`, vin.toLowerCase(), `${vin}\n`]) {
    assert.equal(vinSchema.safeParse(value).success, false);
  }
  assert.equal(vinSchema.safeParse(vin.replace("T", "O")).success, false);
  assert.equal(
    vehicleStatusSchema.safeParse({
      vin,
      displayName: "Nova",
      state: "online",
      batteryLevel: 101,
      estimatedRangeKm: 300,
      chargingState: "Disconnected",
      chargeLimitPercent: 80,
      locked: true,
      cabinTempC: 23,
      climateOn: false,
      sentryMode: true,
      observedAt: "2026-07-10T00:00:00.000Z",
    }).success,
    false,
  );
});

void test("unknown charging states normalize safely", () => {
  assert.equal(normalizeChargingState("Charging"), "Charging");
  assert.equal(normalizeChargingState("Something else"), "Unknown");
  assert.equal(normalizeChargingState(null), null);
  assert.equal(normalizeChargingState(undefined), null);
});

void test("vehicle names become one short readable line", () => {
  assert.equal(vehicleDisplayName("  Nova  ", vin), "Nova");
  assert.equal(vehicleDisplayName("Étoile 🚗", vin), "Étoile 🚗");
  assert.equal(vehicleDisplayName("One\nTwo\u2028Three", vin), "One Two Three");
  assert.equal(vehicleDisplayName("No\u202eva\u200b", vin), "Nova");
  for (const name of [null, undefined, "", " \u200b\n"]) {
    assert.equal(vehicleDisplayName(name, vin), vin);
  }
  for (const name of ["a".repeat(200), "🚗".repeat(200)]) {
    const shortened = vehicleDisplayName(name, vin);
    assert.equal(displayNameSchema.safeParse(shortened).success, true);
    assert.doesNotMatch(shortened, /\p{Cs}/u);
  }
});
