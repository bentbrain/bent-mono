import "../global.css";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { ActivityIndicator, Alert, AppState, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AccountProvider, api, session, useAccount, useSession } from "./account/AccountProvider";
import { ApiError } from "./data/api";
import { deviceCleanup } from "./account/device-cleanup";
import { confirmSignOut, signOutAndForget } from "./account/sign-out";
import { unsavedOnThisIPhone } from "./data/storage";
import { signOutMessage } from "./screens/settings/rules";
import { shareJson } from "./screens/settings/share";
import { haptic } from "./ui/haptics";
import { OfflineError } from "./data/sync-engine";
import { Navigation } from "./navigation/Navigation";
import { Onboarding } from "./screens/settings/Onboarding";
import { SignInScreen } from "./screens/SignInScreen";
import { HealthOutsideAccount } from "./screens/health/HealthOutsideAccount";
import { Button } from "./ui/Button";
import { KeyboardDoneBar } from "./ui/KeyboardDoneBar";
import { Notice } from "./ui/Layout";
import { Ket } from "./ui/Ket";
import { AppText } from "./ui/Text";
import { endAllWorkoutActivities } from "./screens/week/workout/useWorkoutActivity";
import { reminders } from "./data/reminders";
import { widget } from "./data/widget";

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="auto" />
      <Root />
      <KeyboardDoneBar />
    </SafeAreaProvider>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <View
      className="flex-1 items-center justify-center gap-3 bg-screen"
      accessibilityLabel={label}
      testID="screen-loading"
    >
      <Ket size={44} />
      <ActivityIndicator />
    </View>
  );
}

function Root() {
  const state = useSession();
  useEffect(() => {
    void session.restore();
  }, []);
  // When the session ends, by signing out or because Fitness ended the
  // sign-in, the workout leaves the Lock Screen, its timer alert goes and
  // no workout reminders stay scheduled. The reminder settings stay. The
  // session clears the widget when it closes; a clear that failed is tried
  // again each time the app comes to the foreground while signed out.
  const closed = state.status === "signedOut" || state.status === "signingOut";
  useEffect(() => {
    if (!closed) return;
    endAllWorkoutActivities();
    void reminders.cancel();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void widget.signOut(session.generation());
    });
    return () => subscription.remove();
  }, [closed]);
  switch (state.status) {
    case "loading":
      return <Loading label="Opening bent Fitness" />;
    case "signingOut":
      return <Loading label="Signing out" />;
    case "signedOut":
      return <SignInScreen message={state.message} />;
    case "signedIn":
      return state.owner ? (
        <AccountProvider key={state.owner} owner={state.owner}>
          <SignedIn />
        </AccountProvider>
      ) : (
        <FindAccount />
      );
  }
}

/**
 * Asks Fitness which account a new sign-in belongs to, so the app can keep
 * that account's data apart on this iPhone.
 */
function FindAccount() {
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError(null);
    const generation = session.generation();
    api
      .loadRecords()
      .then((result) => session.setOwner(result.owner, generation))
      .catch((e: unknown) => {
        if (!active) return;
        setError(
          e instanceof OfflineError
            ? e.message
            : e instanceof ApiError || e instanceof Error
              ? e.message
              : "Fitness could not open your account.",
        );
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  // The sign-in's account isn't known yet, so signing out here deletes
  // every account's data on this iPhone, as Settings deletes the signed-in
  // account's, and asks first when any of it hasn't synced.
  function signOut() {
    const unsaved = unsavedOnThisIPhone();
    confirmSignOut({
      unsaved: unsaved.count,
      message: signOutMessage(unsaved.count),
      ask: (title, message, choices) => {
        haptic("warning");
        Alert.alert(
          title,
          message,
          choices.map((choice) => ({ text: choice.label, style: choice.style, onPress: choice.run })),
        );
      },
      exportPending: () =>
        void shareJson("fitness-pending.json", unsaved.export(), "Export pending changes").catch((e: unknown) =>
          setError(e instanceof Error ? e.message : "Pending changes could not be exported. Try again."),
        ),
      signOut: () => void signOutAndForget(session, null, deviceCleanup(session)),
    });
  }
  if (!error) return <Loading label="Opening your account" />;
  return (
    <View className="flex-1 justify-center gap-4 bg-screen px-6" testID="screen-account-error">
      <Ket size={40} />
      <AppText textRole="title" weight="bold">
        Your account didn't open
      </AppText>
      <Notice tone="danger">{error}</Notice>
      <Button label="Try again" onPress={() => setAttempt((n) => n + 1)} />
      <Button label="Sign out" tone="plain" onPress={signOut} />
      <HealthOutsideAccount />
    </View>
  );
}

function SignedIn() {
  const { sync, settings } = useAccount();
  if (!sync.ready) {
    if (sync.error || !sync.online)
      return (
        <View className="flex-1 justify-center gap-4 bg-screen px-6" testID="screen-sync-error">
          <Ket size={40} />
          <AppText textRole="title" weight="bold">
            Opening your plan
          </AppText>
          <Notice tone={sync.online ? "danger" : "warning"}>
            {sync.error || "Fitness could not be reached. Connect to the internet to load your plan the first time."}
          </Notice>
          <Button label="Try again" onPress={() => void sync.retry()} />
          <HealthOutsideAccount />
        </View>
      );
    return <Loading label="Opening your plan" />;
  }
  // Without saved settings, onboarding sets up the plan. Offline, its save
  // waits in the queue like any other change.
  if (!settings) return sync.loaded || !sync.online ? <Onboarding /> : <Loading label="Opening your plan" />;
  return <Navigation />;
}
