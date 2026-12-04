import "../global.css";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { Alert, AppState, ScrollView, View } from "react-native";
import { SafeAreaListener, SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { Uniwind } from "uniwind";
import { AccountProvider, api, session, useAccount, useSession } from "./account/AccountProvider";
import {
  accountDataClear,
  keepOpenedAccount,
  openSavedAccount,
  retryDeviceCleanup,
  signOutAndClearAccount,
} from "./account/website";
import { ApiError } from "./data/api";
import {
  accountErrorSignOutNote,
  signOutFromAccountError,
  signOutRetryFailedNote,
  signOutUnfinishedNote,
} from "./account/sign-out";
import { OfflineError } from "./data/sync-engine";
import { Navigation } from "./navigation/Navigation";
import { signOutMessage } from "./screens/settings/rules";
import { clearPickerCopies } from "./screens/settings/pickerFiles";
import { clearExports } from "./screens/settings/share";
import { AssistantHandoff, Onboarding } from "./screens/settings/Onboarding";
import { PendingDeletions, SignInScreen } from "./screens/SignInScreen";
import { HealthOutsideAccount } from "./screens/health/HealthOutsideAccount";
import { Button } from "./ui/Button";
import { KeyboardDoneBar } from "./ui/KeyboardDoneBar";
import { Notice } from "./ui/Layout";
import { Ket } from "./ui/Ket";
import { LaunchScreen, WeekSkeleton } from "./ui/Loading";
import { AppText } from "./ui/Text";
import { endAllWorkoutActivities, useWorkoutActivity } from "./screens/week/workout/useWorkoutActivity";
import { appearance } from "./data/appearance";
import { reminders } from "./data/reminders";
import { widget } from "./data/widget";

export default function App() {
  return (
    <SafeAreaProvider>
      {/* Safe-area classes such as pt-safe read these insets. */}
      <SafeAreaListener onChange={({ insets }) => Uniwind.updateInsets(insets)}>
        <StatusBar style="auto" />
        <Root />
        <KeyboardDoneBar />
      </SafeAreaListener>
    </SafeAreaProvider>
  );
}

function Root() {
  const state = useSession();
  useEffect(() => {
    // No share sheet or photo picker is open yet, so any export file or
    // picker copy is one a sign-out or iOS ending the app left; full exports
    // hold the account's photos. Both are cleared at every launch, whichever
    // account signs in next.
    try {
      clearExports();
    } catch {
      // Tried again at sign-out and at the next launch.
    }
    clearPickerCopies();
    void openSavedAccount();
  }, []);
  // A saved Appearance choice that couldn't be read at launch applies once
  // the database can be read: tried as the session changes, while opening
  // and each time the app comes to the foreground.
  const status = state.status;
  useEffect(() => {
    appearance.retry();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") appearance.retry();
    });
    return () => subscription.remove();
  }, [status]);
  // A sign-out record that can't be read yet keeps the app opening; it's
  // read again every few seconds and when the app comes to the foreground.
  const opening = state.status === "loading";
  useEffect(() => {
    if (!opening) return;
    const timer = setInterval(() => {
      appearance.retry();
      void openSavedAccount();
    }, 5_000);
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void openSavedAccount();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [opening]);
  // When the session ends, by signing out or because Fitness ended the
  // sign-in, the workout leaves the Lock Screen, its timer alert goes and
  // no workout reminders stay scheduled. The reminder settings stay. The
  // session clears the widget when it closes; a clear that failed is tried
  // again each time the app comes to the foreground while signed out, and
  // so are deleting a sign-in that an unfinished sign-out left and the
  // account data a sign-out couldn't delete.
  const closed = state.status === "signedOut" || state.status === "signingOut" || state.status === "signOutUnfinished";
  // While signed in, tokens kept to revoke from an earlier sign-in are
  // revoked again each time the app comes to the foreground.
  const signedIn = state.status === "signedIn";
  useEffect(() => {
    if (!signedIn) return;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void session.retryRevocations();
    });
    return () => subscription.remove();
  }, [signedIn]);
  useEffect(() => {
    if (!closed) return;
    endAllWorkoutActivities();
    void reminders.cancel();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") return;
      void widget.signOut(session.generation());
      void session.finishSignOut();
      void retryDeviceCleanup();
    });
    return () => subscription.remove();
  }, [closed]);
  switch (state.status) {
    case "loading":
      return <LaunchScreen label="Opening bent Fitness" />;
    case "signingOut":
      return <LaunchScreen label="Signing out" />;
    case "signOutUnfinished":
      return <SignOutUnfinished />;
    case "signedOut":
      return <SignInScreen message={state.message} />;
    case "signedIn":
      return state.owner ? <OpenAccount key={state.owner} owner={state.owner} /> : <FindAccount />;
  }
}

/**
 * Opens the account. When a sign-out couldn't delete its data, that data is
 * deleted first, so the account's sync never sends changes discarded by
 * signing out. With no such request, it opens at once.
 */
function OpenAccount({ owner }: { owner: string }) {
  const [state, setState] = useState<"checking" | "open" | "failed">(() =>
    accountDataClear(owner) ? "open" : "checking",
  );
  useEffect(() => {
    if (state !== "checking") return;
    let active = true;
    void keepOpenedAccount(owner).then((kept) => {
      if (active) setState(kept ? "open" : "failed");
    });
    return () => {
      active = false;
    };
  }, [owner, state]);
  if (state === "checking") return <WeekSkeleton label="Opening your account" />;
  if (state === "failed")
    return (
      <View className="flex-1 justify-center gap-4 bg-screen px-6" testID="screen-account-storage">
        <Ket size={40} />
        <AppText textRole="title" weight="bold">
          Your account didn't open
        </AppText>
        <Notice tone="danger">Fitness couldn't update this iPhone's storage. Try again.</Notice>
        <Button label="Try again" onPress={() => setState("checking")} />
        <Button label="Sign out" tone="plain" onPress={() => void signOutFromAccountError(session)} />
        <AppText textRole="footnote" tone="muted">
          {accountErrorSignOutNote}
        </AppText>
      </View>
    );
  return (
    <AccountProvider owner={owner}>
      <SignedIn />
    </AccountProvider>
  );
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
  if (!error) return <WeekSkeleton label="Opening your account" />;
  return (
    <View className="flex-1 justify-center gap-4 bg-screen px-6" testID="screen-account-error">
      <Ket size={40} />
      <AppText textRole="title" weight="bold">
        Your account didn't open
      </AppText>
      <Notice tone="danger">{error}</Notice>
      <Button label="Try again" onPress={() => setAttempt((n) => n + 1)} />
      <Button label="Sign out" tone="plain" onPress={() => void signOutFromAccountError(session)} />
      <AppText textRole="footnote" tone="muted">
        {accountErrorSignOutNote}
      </AppText>
      <HealthOutsideAccount />
    </View>
  );
}

/** Shown while the sign-in that signing out couldn't delete is still on this iPhone. */
function SignOutUnfinished() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  async function retry() {
    setBusy(true);
    setFailed(false);
    const removed = await session.finishSignOut();
    setBusy(false);
    setFailed(!removed);
    setAttempts((n) => n + 1);
  }
  return (
    <SafeAreaView className="flex-1 bg-screen" testID="screen-sign-out-unfinished">
      <ScrollView contentContainerClassName="grow justify-center gap-4 px-6 py-6">
        <Ket size={40} />
        <AppText textRole="title" weight="bold">
          Sign-out didn't finish
        </AppText>
        <Notice tone="danger">{signOutUnfinishedNote}</Notice>
        {failed ? <Notice tone="warning">{signOutRetryFailedNote}</Notice> : null}
        {error ? <Notice tone="danger">{error}</Notice> : null}
        {/* Try again also reads the list again. */}
        <PendingDeletions key={attempts} busy={busy} onBusy={setBusy} onError={setError} />
        <Button label="Try again" busy={busy} disabled={busy} onPress={() => void retry()} />
        <HealthOutsideAccount />
      </ScrollView>
    </SafeAreaView>
  );
}

function SignedIn() {
  const { owner, sync, settings } = useAccount();
  const [showAssistant, setShowAssistant] = useState(false);
  // The Live Activity follows the workout in progress on every screen, so
  // sets handled on the Apple Watch update it too.
  useWorkoutActivity({ records: sync.records, ready: sync.ready, loaded: sync.loaded, units: settings?.units });
  if (!sync.ready || (!settings && !sync.loaded && sync.online)) {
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
          <Button
            label="Sign out and clear this iPhone"
            tone="plain"
            onPress={() => {
              Alert.alert("Sign out of bent Fitness?", signOutMessage(sync.unsaved()), [
                { text: "Cancel", style: "cancel" },
                { text: "Sign out", style: "destructive", onPress: () => void signOutAndClearAccount(owner, sync) },
              ]);
            }}
          />
          <HealthOutsideAccount />
        </View>
      );
    return <WeekSkeleton label="Opening your plan" />;
  }
  // Without saved settings, onboarding sets up the plan. Offline, its save
  // waits in the queue like any other change.
  if (!settings) return <Onboarding onContinueWithAssistant={() => setShowAssistant(true)} />;
  if (showAssistant) return <AssistantHandoff onDone={() => setShowAssistant(false)} />;
  return <Navigation />;
}
