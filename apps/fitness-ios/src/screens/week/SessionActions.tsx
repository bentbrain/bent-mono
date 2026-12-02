import { useState } from "react";
import { View } from "react-native";
import { maximumExtraSessions, settingsId } from "@bent/fitness-contracts/domain";
import type { Routine } from "@bent/fitness-contracts/domain";
import { removableDaySessions, removeDaySession, saveExtraSession, sessionCopy } from "@bent/fitness-contracts/week";
import { useConfiguredAccount } from "../../account/AccountProvider";
import { Button } from "../../ui/Button";
import { Card, Notice } from "../../ui/Layout";
import { AppText } from "../../ui/Text";
import { haptic } from "../../ui/haptics";
import { useWeekNavigation } from "./navigation";

export function SessionActions({ day }: { day: string }) {
  const { settings, sync, today } = useConfiguredAccount();
  const navigation = useWeekNavigation();
  const [mode, setMode] = useState<"add" | "edit" | null>(null);
  const [error, setError] = useState("");
  const full = (settings.extraSessions?.[day]?.length ?? 0) >= maximumExtraSessions;
  const removable = removableDaySessions(settings, day, today, sync.records);

  function toggle(next: "add" | "edit") {
    setError("");
    setMode(mode === next ? null : next);
  }

  function remove(choice: (typeof removable)[number]) {
    const latest = sync.latest(settingsId);
    if (latest?.data?.kind !== "settings") return setError(sessionCopy.failed);
    const result = removeDaySession(latest.data, day, today, sync.getRecords(), choice);
    if ("error" in result) setError(result.error);
    else if (!sync.put(result.settings, settingsId, latest.revision)) setError(sessionCopy.failed);
    else {
      haptic("success");
      setError("");
    }
  }

  function add(routine?: Routine) {
    const latest = sync.latest(settingsId);
    if (latest?.data?.kind !== "settings") return setError(sessionCopy.failed);
    const current = routine && latest.data.routines.find(({ id }) => id === routine.id);
    if (routine && !current) return setError(sessionCopy.unavailable);
    const id = crypto.randomUUID();
    const result = saveExtraSession(latest.data, day, today, sync.getRecords(), {
      add: current ? { id, type: "strength", routine: current } : { id, type: "run" },
    });
    if ("error" in result) setError(result.error);
    else if (!sync.put(result.settings, settingsId, latest.revision)) setError(sessionCopy.failed);
    else {
      haptic("success");
      setMode(null);
      setError("");
    }
  }

  return (
    <>
      <View className="flex-row flex-wrap gap-2">
        <Button label={sessionCopy.add} tone="secondary" icon="plus" onPress={() => toggle("add")} />
        {removable.length > 0 ? (
          <Button label={sessionCopy.edit} tone="secondary" onPress={() => toggle("edit")} />
        ) : null}
      </View>
      {mode === "edit" && removable.length > 0 ? (
        <Card>
          {removable.map((choice) => (
            <Button
              key={choice.id}
              label={sessionCopy.remove(choice.name)}
              tone="secondary"
              onPress={() => remove(choice)}
            />
          ))}
          {error ? <Notice tone="danger">{error}</Notice> : null}
        </Card>
      ) : null}
      {mode === "add" ? (
        <Card>
          {full ? (
            <AppText>{sessionCopy.limit}</AppText>
          ) : (
            <>
              <AppText textRole="headline" weight="bold" accessibilityRole="header">
                {sessionCopy.addStrength}
              </AppText>
              {settings.routines.map((routine) => (
                <Button key={routine.id} label={routine.name} tone="secondary" onPress={() => add(routine)} />
              ))}
              <Button label={sessionCopy.addRun} tone="secondary" onPress={() => add()} />
              <Button
                label={sessionCopy.addStructuredRun}
                tone="secondary"
                onPress={() => navigation.navigate("Run", { date: day, addSession: true })}
              />
            </>
          )}
          {error ? <Notice tone="danger">{error}</Notice> : null}
        </Card>
      ) : null}
    </>
  );
}
