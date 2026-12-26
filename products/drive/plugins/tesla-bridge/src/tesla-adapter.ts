import { z } from "zod";

import {
  normalizeChargingState,
  normalizeVehicleState,
  vehicleDisplayName,
  vehicleStatusSchema,
  vehicleSummarySchema,
} from "./domain.js";
import { fetchTesla } from "./request.js";
import { TeslaTokenStore } from "./token-store.js";

import type { TeslaBridgeConfig } from "./config.js";
import type { VehicleStatus, VehicleSummary } from "./domain.js";

export interface TeslaAdapter {
  listVehicles(): Promise<VehicleSummary[]>;
  getVehicleStatus(vin: string): Promise<VehicleStatus>;
}

const mockVin = "TESTV1N0000000001";

export class MockTeslaAdapter implements TeslaAdapter {
  #status: VehicleStatus = vehicleStatusSchema.parse({
    vin: mockVin,
    displayName: "Nova",
    state: "online",
    batteryLevel: 72,
    estimatedRangeKm: 348,
    chargingState: "Disconnected",
    chargeLimitPercent: 80,
    locked: true,
    cabinTempC: 27.5,
    climateOn: false,
    sentryMode: true,
    observedAt: new Date().toISOString(),
    dataSource: "mock",
  });

  async listVehicles(): Promise<VehicleSummary[]> {
    return [
      vehicleSummarySchema.parse({
        vin: this.#status.vin,
        displayName: this.#status.displayName,
        state: this.#status.state,
      }),
    ];
  }

  async getVehicleStatus(vin: string): Promise<VehicleStatus> {
    this.#requireVehicle(vin);
    this.#status = vehicleStatusSchema.parse({
      ...this.#status,
      observedAt: new Date().toISOString(),
    });
    return this.#status;
  }

  #requireVehicle(vin: string): void {
    if (vin !== this.#status.vin) {
      throw new Error(`Vehicle ${vin} was not found.`);
    }
  }
}

const fleetVehiclesResponseSchema = z.object({
  response: z.array(
    z.object({
      vin: z.string(),
      display_name: z.string().nullable().optional(),
      state: z.string().optional(),
    }),
  ),
});

const fleetVehicleDataResponseSchema = z.object({
  response: z.object({
    vin: z.string(),
    display_name: z.string().nullable().optional(),
    state: z.string().optional(),
    charge_state: z
      .object({
        battery_level: z.number().optional(),
        battery_range: z.number().optional(),
        charging_state: z.string().optional(),
        charge_limit_soc: z.number().optional(),
      })
      .optional(),
    climate_state: z
      .object({
        inside_temp: z.number().optional(),
        is_climate_on: z.boolean().optional(),
      })
      .optional(),
    vehicle_state: z
      .object({
        locked: z.boolean().optional(),
        sentry_mode: z.boolean().optional(),
      })
      .optional(),
  }),
});

class FleetApiTeslaAdapter implements TeslaAdapter {
  readonly #accessToken: string | undefined;
  readonly #clientId: string | undefined;
  readonly #tokenStore: TeslaTokenStore | undefined;
  readonly #fleetApiBaseUrl: string;

  constructor(config: TeslaBridgeConfig) {
    if (!config.accessToken && !config.clientId) {
      throw new Error(
        "TESLA_CLIENT_ID or TESLA_ACCESS_TOKEN is required in live mode.",
      );
    }
    this.#accessToken = config.accessToken;
    this.#clientId = config.clientId;
    this.#tokenStore = config.accessToken
      ? undefined
      : new TeslaTokenStore(config.tokenFile, config.tokenEndpoint);
    this.#fleetApiBaseUrl = config.fleetApiBaseUrl;
  }

  async listVehicles(): Promise<VehicleSummary[]> {
    const body = await this.#request("api/1/vehicles");
    const parsed = fleetVehiclesResponseSchema.parse(body);
    return parsed.response.map((vehicle) =>
      vehicleSummarySchema.parse({
        vin: vehicle.vin,
        displayName: vehicleDisplayName(vehicle.display_name, vehicle.vin),
        state: normalizeVehicleState(vehicle.state),
      }),
    );
  }

  async getVehicleStatus(vin: string): Promise<VehicleStatus> {
    const body = await this.#request(
      `api/1/vehicles/${encodeURIComponent(vin)}/vehicle_data`,
    );
    const parsed = fleetVehicleDataResponseSchema.parse(body).response;
    return vehicleStatusSchema.parse({
      vin: parsed.vin,
      displayName: vehicleDisplayName(parsed.display_name, parsed.vin),
      state: normalizeVehicleState(parsed.state),
      batteryLevel: parsed.charge_state?.battery_level ?? null,
      estimatedRangeKm:
        parsed.charge_state?.battery_range === undefined
          ? null
          : Math.round(parsed.charge_state.battery_range * 1.60934),
      chargingState: normalizeChargingState(
        parsed.charge_state?.charging_state,
      ),
      chargeLimitPercent: parsed.charge_state?.charge_limit_soc ?? null,
      locked: parsed.vehicle_state?.locked ?? null,
      cabinTempC: parsed.climate_state?.inside_temp ?? null,
      climateOn: parsed.climate_state?.is_climate_on ?? null,
      sentryMode: parsed.vehicle_state?.sentry_mode ?? null,
      observedAt: new Date().toISOString(),
      dataSource: "fleet-api",
    });
  }

  async #request(path: string): Promise<unknown> {
    const base = this.#fleetApiBaseUrl;
    const url = new URL(path, base.endsWith("/") ? base : `${base}/`);
    let response = await this.#send(url, await this.#getAccessToken());
    if (response.status === 401 && this.#tokenStore && this.#clientId) {
      response = await this.#send(
        url,
        await this.#tokenStore.refresh(this.#clientId),
      );
    }
    const body: unknown = await response.json();
    if (!response.ok) {
      throw new Error(`Tesla request failed with HTTP ${response.status}.`);
    }
    return body;
  }

  async #getAccessToken(): Promise<string> {
    if (this.#accessToken) {
      return this.#accessToken;
    }
    if (!this.#tokenStore || !this.#clientId) {
      throw new Error("Tesla OAuth token storage is not configured.");
    }
    return this.#tokenStore.getAccessToken(this.#clientId);
  }

  #send(url: URL, accessToken: string): Promise<Response> {
    return fetchTesla(url, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
  }
}

export function createTeslaAdapter(config: TeslaBridgeConfig): TeslaAdapter {
  return config.mode === "mock"
    ? new MockTeslaAdapter()
    : new FleetApiTeslaAdapter(config);
}
