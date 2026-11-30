import { useState } from "react";
import { Alert, View } from "react-native";
import { defaultSettings, localDate, settingsId } from "@bent/fitness-contracts/domain";
import { displayUnits, firstPlan, planSummary, setupCopy } from "@bent/fitness-contracts/onboarding";
import { useAccount } from "../../account/AccountProvider";
import { openAccountDeletion, openAssistantSetup, signOutAndClearAccount } from "../../account/website";
import { signOutMessage } from "./rules";
import { useSetupAvailability } from "../../account/setup";
import { Button } from "../../ui/Button";
import { Field, Segmented, TextField } from "../../ui/Form";
import { haptic } from "../../ui/haptics";
import { Ket } from "../../ui/Ket";
import { Card, Notice, Screen } from "../../ui/Layout";
import { AppText } from "../../ui/Text";

/** Creates the account's first settings after the user chooses how to start. */
export function Onboarding({ onContinueWithAssistant }: { onContinueWithAssistant: () => void }) {
  const { owner, sync } = useAccount();
  const { assistantSetup } = useSetupAvailability();
  const [timezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [starter] = useState(() => defaultSettings(localDate(timezone), timezone));
  const [goal, setGoal] = useState(starter.goal);
  const [units, setUnits] = useState(starter.units);
  const summary = planSummary(starter);
  const [error, setError] = useState("");

  const [openError, setOpenError] = useState("");

  function save(assistant: boolean) {
    const plan = firstPlan(timezone, goal, units);
    if (!plan) {
      setError(setupCopy.goalError);
      return;
    }
    if (!sync.put(plan, settingsId, 0)) {
      haptic("error");
      return;
    }
    haptic("success");
    if (assistant) onContinueWithAssistant();
  }

  return (
    <Screen testID="screen-onboarding" className="pt-8">
      <View className="flex-row items-center gap-2.5">
        <Ket expression="nudge" motion size={112} />
        <AppText textRole="display" weight="bold" accessibilityRole="header" className="flex-1">
          {setupCopy.title}
        </AppText>
      </View>

      <Card className="gap-4">
        <AppText textRole="headline" weight="semibold" accessibilityRole="header">
          {setupCopy.profile}
        </AppText>
        <TextField
          label={setupCopy.goal}
          value={goal}
          onChangeText={(value) => {
            setGoal(value);
            setError("");
          }}
          maxLength={160}
          error={error || undefined}
        />
        <Field label={setupCopy.units}>
          <Segmented label={setupCopy.units} options={displayUnits} value={units} onChange={setUnits} />
        </Field>
        <AppText tone="muted">Timezone · {timezone}</AppText>
      </Card>

      <Card className="gap-3">
        <AppText textRole="headline" weight="semibold" accessibilityRole="header">
          {setupCopy.starter}
        </AppText>
        <AppText tone="secondary">{setupCopy.starterDescription}</AppText>
        {sync.error ? <Notice tone="danger">{sync.error}</Notice> : null}
        <Button label={setupCopy.save} onPress={() => save(false)} testID="set-up-plan" />
        {assistantSetup ? (
          <>
            <Button label={setupCopy.assistant} tone="secondary" onPress={() => save(true)} />
            <AppText tone="secondary">{setupCopy.assistantDescription}</AppText>
          </>
        ) : null}
        {[
          { label: "Strength", value: summary.strength },
          { label: "Runs", value: summary.runs },
          { label: "Food", value: summary.food },
        ].map(({ label, value }) => (
          <View key={label} accessible accessibilityLabel={`${label}: ${value}`}>
            <AppText textRole="caption" weight="semibold" tone="muted">
              {label}
            </AppText>
            <AppText weight="medium">{value}</AppText>
          </View>
        ))}
        <AppText textRole="footnote" tone="secondary">
          {summary.introduction}
        </AppText>
      </Card>
      {openError ? <Notice tone="danger">{openError}</Notice> : null}
      <Button
        label="Delete account"
        tone="danger"
        onPress={() => {
          setOpenError("");
          void openAccountDeletion(owner, sync).catch(() =>
            setOpenError("Fitness could not open the website. Try again."),
          );
        }}
      />
      <Button
        label="Sign out"
        tone="plain"
        onPress={() =>
          Alert.alert("Sign out of bent Fitness?", signOutMessage(sync.unsaved()), [
            { text: "Cancel", style: "cancel" },
            { text: "Sign out", style: "destructive", onPress: () => void signOutAndClearAccount(owner, sync) },
          ])
        }
      />
    </Screen>
  );
}

export function AssistantHandoff({ onDone }: { onDone: () => void }) {
  const { owner, sync } = useAccount();
  const [error, setError] = useState("");

  return (
    <Screen testID="screen-assistant-setup" className="pt-8">
      <AppText textRole="display" weight="bold" accessibilityRole="header">
        {setupCopy.assistant}
      </AppText>
      <AppText>{setupCopy.assistantDescription}</AppText>
      <AppText tone="secondary">
        Continue on the Fitness website to choose and connect an assistant. Sign in with the same account if asked.
      </AppText>
      {sync.profilePending ? <Notice tone="warning">{setupCopy.sync}</Notice> : null}
      {sync.error ? <Notice tone="danger">{sync.error}</Notice> : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button
        label="Continue on the website"
        disabled={sync.profilePending}
        onPress={() => {
          setError("");
          void openAssistantSetup(owner).catch(() => setError("Fitness could not open the website. Try again."));
        }}
      />
      {sync.profilePending && !sync.saving && !sync.conflict && !sync.rejected ? (
        <Button label="Retry sync" tone="secondary" onPress={() => void sync.retry()} />
      ) : null}
      <Button label="Back to week" tone="plain" onPress={onDone} />
    </Screen>
  );
}
