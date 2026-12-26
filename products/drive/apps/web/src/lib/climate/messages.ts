import type { ClimateRequest, ClimateState } from "./signer";

// Every text here is fixed. Nothing from Tesla or the signer is repeated.
const rejections = new Map([
  ["commands_off", "Climate changes were switched off."],
  ["restarted", "The approval service restarted first."],
  ["time_ran_out", "The approval ran out of time."],
  [
    "mode_unknown",
    "The car did not report its climate mode, so the change was refused.",
  ],
  [
    "mode_changed",
    "The car's climate mode changed after the request was made. Ask again if the change is still wanted.",
  ],
  [
    "pet_mode_active",
    "Pet Mode is on, and the temperature is not changed while it is. Use the Tesla app instead.",
  ],
  [
    "camp_mode_active",
    "Camp Mode is on, and the temperature is not changed while it is. Use the Tesla app instead.",
  ],
  [
    "pet_mode_already_on",
    "The car reports that Pet Mode is already on. Check it in the Tesla app.",
  ],
  [
    "car_unavailable",
    "The car is asleep, offline or did not answer. It is not woken for a request. Open the Tesla app to wake it, then ask again.",
  ],
  [
    "tesla_sign_in_needed",
    "Tesla did not accept the sign-in. Connect the app again and allow climate changes.",
  ],
  ["tesla_busy", "Tesla is limiting requests. Try again later."],
  ["tesla_unavailable", "Tesla did not answer. Try again later."],
  ["key_not_paired", "The approval service's key is not paired with this car."],
  ["access_ended", "The app's access ended before the change was sent."],
  [
    "access_unconfirmed",
    "The app's access could not be confirmed, so the change was not sent.",
  ],
  ["passkey_removed", "The passkey was removed before the change was sent."],
  ["car_not_permitted", "This car is no longer set up for climate changes."],
  ["refused_by_car", "The car refused the change."],
  ["refused_by_tesla", "Tesla refused the change."],
]);

const stateNames: Record<ClimateState, string> = {
  checking: "Checking",
  pending: "Waiting for approval",
  approved: "Sending",
  sending: "Sending",
  succeeded: "Accepted by the car",
  rejected: "Not made",
  unknown: "Result unknown",
  expired: "Ran out of time",
  denied: "Denied",
};

export function describeClimateState({
  state,
  clearUrl,
}: ClimateRequest): string {
  return state === "unknown" && !clearUrl
    ? "Checked by a person"
    : stateNames[state];
}

/** Says what a request's state means, without claiming more than is known. */
export function describeClimateRequest(request: ClimateRequest): string {
  switch (request.state) {
    case "checking":
      return "The car is being checked. Look at the status again in a few seconds.";
    case "pending":
      return "Waiting for approval. Open the approval link and confirm with a passkey before it expires. Nothing has been sent to the car.";
    case "approved":
    case "sending":
      return "Approved. The change is on its way to the car. Look at the status again in a few seconds.";
    case "succeeded":
      return request.action === "turn_on_pet_mode"
        ? "The car accepted Pet Mode. This does not prove that Pet Mode is running or that the cabin is safe. Check Pet Mode in the Tesla app before leaving a pet in the car. Turn it off in the Tesla app or on the car's screen."
        : "The car accepted the temperature setting. This does not turn the climate system on and does not prove the cabin temperature.";
    case "denied":
      return "The request was denied. Nothing was sent to the car.";
    case "expired":
      return "The request ran out of time. Nothing was sent to the car.";
    case "unknown":
      return request.clearUrl
        ? "The result is unknown. The car may have made the change. Check the climate settings in the Tesla app, then use the check link to confirm. New requests for this car are blocked until then."
        : "The result is unknown. The car may have made the change. A person has since confirmed that they checked the car.";
    case "rejected":
      return `The change was not made. ${rejections.get(request.reason ?? "") ?? "The approval service had a problem."}`;
  }
}

const refusals = new Map([
  [
    "invalid_command",
    "Choose a temperature from 15 to 28 °C in steps of 0.5, or Pet Mode without a temperature.",
  ],
  [
    "tesla_token_too_old",
    "The Tesla sign-in is about to be renewed. Try again in a few minutes.",
  ],
  [
    "not_permitted",
    "Climate changes are not set up for this person and car on the approval service.",
  ],
  ["commands_off", "Climate changes are switched off."],
  [
    "request_changed",
    "This requestId was already used for a different change. Use a new one for a new change.",
  ],
  [
    "request_open",
    "Another climate request is still open for this person or car. It has to be approved, denied or run out of time first.",
  ],
  [
    "limit_reached",
    "The limit for climate requests is reached. Wait before asking again.",
  ],
  ["not_found", "This connection has no climate request with that reference."],
]);

/** Says why the approval service did not take a request. */
export function describeClimateRefusal(
  code: string,
  commandsPage: string,
): string {
  if (code === "result_unknown") {
    return `An earlier change to this car has an unknown result. Check the car in the Tesla app, then confirm that on ${commandsPage}. New requests for this car are blocked until then.`;
  }
  return (
    refusals.get(code) ??
    "The approval service did not answer as expected. No change was approved or sent by this call. Ask the person before you repeat it, and use the same requestId."
  );
}

/** Says why a request's result could not be read, which rules nothing out. */
export function describeClimateStatusFailure(code: string): string {
  const known = ["not_found", "limit_reached"].includes(code)
    ? refusals.get(code)
    : undefined;
  return (
    known ??
    "The result of this request could not be read. The car may have made the change. Check the climate settings in the Tesla app, or look at the status again later."
  );
}

export function describeClimateChange({
  action,
  temperatureTenthsC,
}: Pick<ClimateRequest, "action" | "temperatureTenthsC">): string {
  return action === "turn_on_pet_mode"
    ? "Turn Pet Mode on"
    : `Set the cabin to ${(temperatureTenthsC ?? 0) / 10} °C`;
}
