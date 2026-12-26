import { z } from "zod";

/** A 17-character VIN. The letters I, O and Q are never used. */
export const vinSchema = z.string().regex(/^[A-HJ-NPR-Z\d]{17}$/);

const maxDisplayNameLength = 40;

export const displayNameSchema = z.string().min(1).max(maxDisplayNameLength);

/**
 * Prepares an owner-chosen vehicle name for a tool result. It becomes one short
 * line without control, formatting or bidirectional characters, and falls back
 * to the VIN when nothing readable is left.
 */
export function vehicleDisplayName(
  name: string | null | undefined,
  vin: string,
): string {
  const line = (name ?? "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[\p{Cf}\p{Co}\p{Cs}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  let shortened = "";
  for (const character of line) {
    if (shortened.length + character.length > maxDisplayNameLength) {
      break;
    }
    shortened += character;
  }
  return shortened.trim() || vin;
}

export const chargingStateSchema = z.enum([
  "Disconnected",
  "NoPower",
  "Starting",
  "Charging",
  "Complete",
  "Stopped",
  "Unknown",
]);

export type ChargingState = z.infer<typeof chargingStateSchema>;

export function normalizeChargingState(
  value: string | null | undefined,
): ChargingState | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = chargingStateSchema.safeParse(value);
  return parsed.success ? parsed.data : "Unknown";
}

export const vehicleStateSchema = z.enum([
  "online",
  "asleep",
  "offline",
  "unknown",
]);

export type VehicleState = z.infer<typeof vehicleStateSchema>;

export const vehicleSummarySchema = z.object({
  vin: vinSchema,
  displayName: displayNameSchema,
  state: vehicleStateSchema,
});

export type VehicleSummary = z.infer<typeof vehicleSummarySchema>;

export const vehicleStatusSchema = z.object({
  vin: vinSchema,
  displayName: displayNameSchema,
  state: vehicleStateSchema,
  batteryLevel: z.number().min(0).max(100).nullable(),
  estimatedRangeKm: z.number().nonnegative().nullable(),
  chargingState: chargingStateSchema.nullable(),
  chargeLimitPercent: z.number().min(0).max(100).nullable(),
  locked: z.boolean().nullable(),
  cabinTempC: z.number().nullable(),
  climateOn: z.boolean().nullable(),
  sentryMode: z.boolean().nullable(),
  observedAt: z.string().datetime(),
});

export type VehicleStatus = z.infer<typeof vehicleStatusSchema>;

export function normalizeVehicleState(value: string | undefined): VehicleState {
  const parsed = vehicleStateSchema.safeParse(value);
  return parsed.success ? parsed.data : "unknown";
}
