import { parseRestOverride } from "@bent/fitness-contracts/timing";
import { AppState } from "react-native";
import { WorkoutWatch } from "../../modules/workout-activity";
import { activeWorkout } from "../screens/week/logic";
import { subscribeToHolds, workoutHold } from "../screens/week/workout/HoldTimer";
import { workoutInputKeys, workoutRestKey } from "../screens/week/workout/inputs";
import { drafts } from "./storage";
import type { SyncEngine } from "./sync-engine";
import { applyWatchCommand, createWatchSnapshot } from "./watch-workout";

const signedOut = JSON.stringify({ version: 1, title: "Open Fitness on iPhone" });

export function clearWatch() {
  WorkoutWatch?.publish(signedOut);
}

export function setWatchVoiceScope(scope: string | null) {
  WorkoutWatch?.setRunVoiceScope(scope);
}

/** Keeps the companion in step with this sign-in, including edits made outside the logger. */
export function connectWatch(engine: SyncEngine, owner: string, signedIn: () => boolean, voiceScope: string | null) {
  const native = WorkoutWatch;
  if (!native) return () => {};
  let active = true;
  const scope = crypto.randomUUID();
  const snapshotFor = createWatchSnapshot(scope, undefined, voiceScope);
  const recent: string[] = [];
  const holdFor = () => {
    const activeRecord = activeWorkout(engine.getState().records);
    return activeRecord ? workoutHold(activeRecord.id) : null;
  };
  const publish = () => {
    if (!active) return;
    if (!signedIn()) clearWatch();
    else native.publish(JSON.stringify(snapshotFor(engine.getState(), holdFor(), Date.now())));
  };

  const commands = native.addListener("onCommand", ({ token, request }) => {
    if (!active) return;
    if (request == null) {
      if (!signedIn()) {
        publish();
        native.reply(token, null, true);
        return;
      }
      void engine.refresh().then(
        (reconciled) => {
          if (!active || !signedIn()) return;
          publish();
          if (native.isPending(token)) native.reply(token, null, reconciled);
        },
        () => {
          if (!active || !signedIn()) return;
          publish();
          if (native.isPending(token)) native.reply(token, null, false);
        },
      );
      return;
    }
    if (!native.isPending(token)) return;
    let message = "Open Fitness on iPhone and try again.";
    if (signedIn()) {
      try {
        const state = engine.getState();
        const hold = holdFor();
        const now = Date.now();
        const { identity } = snapshotFor(state, hold, now);
        const result = recent.includes(request)
          ? null
          : applyWatchCommand(JSON.parse(request), {
              state,
              scope,
              hold,
              now,
              identity,
              hasDraft: (id) => Object.values(workoutInputKeys(id)).some((key) => drafts.get(owner, key) !== null),
              restOverride: (id) => {
                try {
                  return parseRestOverride(drafts.get(owner, workoutRestKey(id)));
                } catch {
                  return null;
                }
              },
              put: (data, id, revision) => engine.put(data, id, revision),
              latest: (id) => engine.latest(id),
            });
        if (result === null && !recent.includes(request)) {
          recent.push(request);
          if (recent.length > 24) recent.shift();
        }
        publish();
        native.reply(token, result, false);
        return;
      } catch {
        message = "Open Fitness on iPhone to check the save status.";
      }
    }
    native.reply(token, message, false);
  });
  const unsubscribe = engine.subscribe(publish);
  const unsubscribeHolds = subscribeToHolds(publish);
  const appState = AppState.addEventListener("change", (next) => {
    if (next === "active") publish();
  });
  const timer = setInterval(publish, 30_000);
  publish();
  return () => {
    active = false;
    clearInterval(timer);
    unsubscribe();
    unsubscribeHolds();
    appState.remove();
    commands.remove();
    clearWatch();
  };
}
