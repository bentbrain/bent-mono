import { z } from "zod";

import { vehicleStatusSchema as baseVehicleStatusSchema } from "@bent-build/tesla-contracts";

export {
  normalizeChargingState,
  normalizeVehicleState,
  vehicleDisplayName,
  vehicleSummarySchema,
  vinSchema,
} from "@bent-build/tesla-contracts";

export type { VehicleSummary } from "@bent-build/tesla-contracts";

export const vehicleStatusSchema = baseVehicleStatusSchema.extend({
  dataSource: z.enum(["mock", "fleet-api"]),
});

export type VehicleStatus = z.infer<typeof vehicleStatusSchema>;
