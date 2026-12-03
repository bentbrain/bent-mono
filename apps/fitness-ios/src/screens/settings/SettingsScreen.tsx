import { nativeApplicationVersion, nativeBuildVersion } from "expo-application";
import { openBrowserAsync } from "expo-web-browser";
import { useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { fitnessOrigin, useConfiguredAccount } from "../../account/AccountProvider";
import { openAccountDeletion, openAssistantSetup, signOutAndClearAccount } from "../../account/website";
import { useSetupAvailability } from "../../account/setup";
import { setupCopy } from "@bent/fitness-contracts/onboarding";
import { appearanceCopy, themeChoices } from "@bent/fitness-contracts/appearance";
import type { ThemePreference } from "@bent/fitness-contracts/appearance";
import { appearance, useAppearance } from "../../data/appearance";
import { useReminderSettings } from "../../data/reminders";
import { clockText } from "../../logic/reminders";
import { useTabNavigation } from "../../navigation/hooks";
import { Button } from "../../ui/Button";
import { haptic } from "../../ui/haptics";
import { Notice } from "../../ui/Layout";
import { TabScreen } from "../../ui/TabScreen";
import { ListRow, ListSection } from "../../ui/List";
import { Segmented } from "../../ui/Form";
import { AppText } from "../../ui/Text";
import { signOutMessage } from "./rules";
import { shareJson } from "./share";

/** The Settings tab: profile, plan, equipment, reminders, appearance, Apple Health, data and the account. */
export function SettingsScreen() {
  const navigation = useTabNavigation<"SettingsTab">();
  const { owner, sync, settings, api } = useConfiguredAccount();
  const reminder = useReminderSettings();
  const theme = useAppearance();
  const [themeUnsaved, setThemeUnsaved] = useState(false);
  function chooseTheme(next: ThemePreference) {
    const saved = appearance.set(next);
    setThemeUnsaved(!saved);
    if (!saved) haptic("error");
  }
  const { assistantSetup } = useSetupAvailability();
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");

  async function exportAccount() {
    setExporting(true);
    setError("");
    try {
      const text = await api.exportAccount();
      JSON.parse(text);
      await shareJson("fitness-export.json", text, "Export account data and photos");
      haptic("success");
    } catch {
      haptic("error");
      setError("Export did not finish. No file was saved. Check your connection and try again.");
    } finally {
      setExporting(false);
    }
  }

  async function exportPending() {
    setError("");
    try {
      await shareJson("fitness-pending.json", sync.draftExport(), "Export pending changes");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Pending changes could not be exported. Try again.");
    }
  }

  function signOut() {
    haptic("warning");
    // Queued changes and typed workout values both stay only on this iPhone.
    const unsaved = sync.unsaved();
    Alert.alert("Sign out of bent Fitness?", signOutMessage(unsaved), [
      { text: "Cancel", style: "cancel" },
      ...(unsaved > 0 ? [{ text: "Export pending changes", onPress: () => void exportPending() }] : []),
      {
        text: "Sign out",
        style: "destructive" as const,
        onPress: () => void signOutAndClearAccount(owner, sync),
      },
    ]);
  }

  const version = [nativeApplicationVersion, nativeBuildVersion ? `(${nativeBuildVersion})` : null]
    .filter(Boolean)
    .join(" ");

  return (
    <TabScreen title="Settings" testID="screen-settings">
      <ListSection title="Plan">
        <ListRow
          label="Profile and targets"
          description={`${settings.calories} kcal · ${settings.protein} g protein · ${settings.units}`}
          icon="person.fill"
          iconTile="bg-primary"
          navigates
          onPress={() => navigation.navigate("Profile")}
          testID="open-profile"
        />
        <ListRow
          label="Repeating week"
          description="Training days, rotation, sets and rest"
          icon="calendar"
          iconTile="bg-primary"
          navigates
          onPress={() => navigation.navigate("PlanSettings")}
          testID="open-plan-settings"
        />
        <ListRow
          label="Equipment and photos"
          description={`${settings.equipment.length} ${settings.equipment.length === 1 ? "item" : "items"} · ${settings.dumbbellsKg.length} dumbbell sizes`}
          icon="dumbbell.fill"
          iconTile="bg-primary"
          navigates
          onPress={() => navigation.navigate("Equipment")}
          testID="open-equipment"
        />
        {assistantSetup ? (
          <ListRow
            label={setupCopy.assistant}
            disabled={sync.profilePending}
            description={sync.profilePending ? setupCopy.sync : undefined}
            icon="bubble.left.and.bubble.right"
            iconTile="bg-primary"
            navigates
            onPress={() => {
              setError("");
              void openAssistantSetup(owner).catch(() => setError("Fitness could not open the website. Try again."));
            }}
          />
        ) : null}
        <ListRow
          label="Reminders"
          description={
            reminder.enabled
              ? `${reminder.restDays ? "Every day" : "Training days"} at ${clockText(reminder.minutes)}`
              : "Off"
          }
          icon="bell.fill"
          iconTile="bg-primary"
          navigates
          onPress={() => navigation.navigate("Reminders")}
          testID="open-reminders"
        />
      </ListSection>

      <ListSection title={appearanceCopy.title} footer={appearanceCopy.note("on this iPhone")} testID="appearance">
        <View className="p-3">
          <Segmented
            label={appearanceCopy.label}
            options={themeChoices}
            value={theme}
            onChange={chooseTheme}
            testID="appearance-theme"
          />
        </View>
      </ListSection>
      {themeUnsaved ? (
        <Notice
          tone="danger"
          testID="appearance-error"
          action={<Button label="Try again" tone="plain" size="compact" onPress={() => chooseTheme(theme)} />}
        >
          {`${themeChoices.find((choice) => choice.value === theme)?.label ?? "This"} applies until the app closes, because this iPhone couldn't save it. Try again to keep it.`}
        </Notice>
      ) : null}

      <ListSection title="Apple Health">
        <ListRow
          label="Apple Health"
          description="Weigh-ins and runs from Apple Health"
          icon="heart.fill"
          iconTile="bg-missed"
          navigates
          onPress={() => navigation.navigate("HealthSync")}
          testID="open-health"
        />
      </ListSection>

      <ListSection title="Data" footer="Finish syncing before exporting. Store your export privately.">
        {sync.pending > 0 ? (
          <ListRow label="Finish syncing to export your account." icon="clock" testID="export-waiting" />
        ) : (
          <ListRow
            label={exporting ? "Preparing complete export…" : "Export account data and photos"}
            icon="square.and.arrow.up"
            tone="primary"
            disabled={exporting}
            trailing={exporting ? <ActivityIndicator /> : undefined}
            onPress={() => void exportAccount()}
            testID="export-account"
          />
        )}
        {sync.unsaved() > 0 || sync.conflict || sync.error ? (
          <ListRow
            label="Export pending changes"
            description="The changes on this iPhone that Fitness has not saved"
            icon="tray.and.arrow.up"
            tone="primary"
            onPress={() => void exportPending()}
            testID="export-pending"
          />
        ) : null}
      </ListSection>
      {error ? (
        <Notice tone="danger" testID="data-error">
          {error}
        </Notice>
      ) : null}

      <ListSection
        title="Account"
        footer="Signing out keeps Apple Health sync connected until you disconnect it under Apple Health."
      >
        <ListRow
          label="Manage account"
          description="Profile, email and security"
          icon="person.crop.circle"
          tone="primary"
          onPress={() => void openBrowserAsync(`${fitnessOrigin}/account`)}
          testID="manage-account"
        />
        <ListRow
          label="Sign out"
          icon="rectangle.portrait.and.arrow.right"
          tone="danger"
          onPress={signOut}
          testID="sign-out"
        />
        <ListRow
          label="Delete account"
          description="Permanently remove your Fitness account and stored data"
          icon="trash"
          tone="danger"
          onPress={() => {
            setError("");
            void openAccountDeletion(owner, sync).catch(() =>
              setError("Fitness could not open the website. Try again."),
            );
          }}
          testID="delete-account"
        />
      </ListSection>

      <AppText textRole="footnote" tone="muted" className="text-center" testID="app-version">
        bent Fitness{version ? ` ${version}` : ""}
      </AppText>
    </TabScreen>
  );
}
