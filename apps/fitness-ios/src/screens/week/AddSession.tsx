import { useState } from "react";
import { maximumExtraSessions, settingsId } from "@bent/fitness-contracts/domain";
import type { Routine } from "@bent/fitness-contracts/domain";
import { saveExtraSession, sessionCopy } from "@bent/fitness-contracts/week";
import { useConfiguredAccount } from "../../account/AccountProvider";
import { Button } from "../../ui/Button";
import { Card, Notice } from "../../ui/Layout";
import { AppText } from "../../ui/Text";
import { haptic } from "../../ui/haptics";
import { useWeekNavigation } from "./navigation";

export function AddSession({ day }: { day: string }) {
  const { settings, sync, today } = useConfiguredAccount();
  const navigation = useWeekNavigation();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const full = (settings.extraSessions?.[day]?.length ?? 0) >= maximumExtraSessions;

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
      setOpen(false);
      setError("");
    }
  }

  return (
    <>
      <Button label={sessionCopy.add} tone="secondary" icon="plus" onPress={() => setOpen(!open)} />
      {open ? (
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
