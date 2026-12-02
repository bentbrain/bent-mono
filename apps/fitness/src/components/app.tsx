import { useEffect, useMemo, useState } from "react";
import {
  Link,
  Outlet,
  useLoaderData,
  useLocation,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { AccountContext, useAccount } from "./account-context";
import {
  UserButton,
  SignInButton,
  SignUpButton,
  useAuth,
} from "@clerk/tanstack-react-start";
import { Button } from "@bent/ui/sdk/button";
import { AgentBridge } from "./agent";
import { ConfirmDialog } from "./confirm";
import { appContract } from "@bent/fitness-contracts";
import { localDate, settingsId } from "@bent/fitness-contracts/domain";
import { load, save } from "../server/functions";
import { pruneRestOverrides } from "../storage-keys";
import { useSync } from "../sync";
import type { Transport } from "../sync";
import { download } from "./fields";
import { Nutrition } from "./nutrition";
import { Bodyweight } from "./bodyweight";
import { SettingsEditor } from "./settings";
import { AccountHandoffMismatch } from "./account-handoff";
import { Onboarding } from "./onboarding";
import { setupCopy } from "@bent/fitness-contracts/onboarding";
import { History } from "./history";
import { Icon } from "./icons";
import { Ket } from "./ket";
import { PageRegion } from "./page-region";
import type { IconName } from "./icons";
import { Disclosure } from "@bent/ui/sdk/disclosure";
export function AuthenticatedApp() {
  const { userId, isLoaded } = useAuth();
  const location = useLocation();
  const assistantSetup =
    location.pathname.replace(/\/$/, "") === "/setup-assistant";
  const assistantAccount = assistantSetup
    ? new URLSearchParams(location.searchStr).get("owner")
    : null;
  const returnPath = assistantAccount
    ? "/setup-assistant?" + new URLSearchParams({ owner: assistantAccount })
    : assistantSetup
      ? "/setup-assistant"
      : "/";
  if (!isLoaded)
    return (
      <p className="loading ket-row">
        <Ket />
        Loading account…
      </p>
    );
  if (userId && assistantAccount && userId !== assistantAccount)
    return <AccountHandoffMismatch returnPath={returnPath} />;
  return userId ? (
    <Account key={userId} owner={userId} />
  ) : (
    <Welcome afterSignIn={returnPath} />
  );
}
function Welcome({ afterSignIn }: { afterSignIn: string }) {
  const { assistantEndpoint, betaOpen, publicSignup } = useLoaderData({
    from: "__root__",
  });
  return (
    <main className="landing">
      <Ket motion size={148} />
      <div className="wordmark">
        bent<span>/</span>fitness
      </div>
      <h1>Track strength sessions, runs, food and bodyweight.</h1>
      <div className="setup-actions">
        {publicSignup && (
          <SignUpButton mode="modal" forceRedirectUrl={afterSignIn}>
            <Button appearance="primary">Create account</Button>
          </SignUpButton>
        )}
        <SignInButton mode="modal" forceRedirectUrl={afterSignIn}>
          <Button appearance={publicSignup ? "outline" : "primary"}>
            Sign in
          </Button>
        </SignInButton>
        {betaOpen && (
          <Button appearance="outline" render={<Link to="/beta" />}>
            Join the iPhone beta
          </Button>
        )}
      </div>
      <p className="muted">
        {publicSignup
          ? "Your training and nutrition stay private."
          : "Access is by invitation."}
      </p>
      <ul className="landing-jobs">
        <li>
          <strong>Week</strong>
          See what is planned each day and start the next session.
        </li>
        <li>
          <strong>Exercises</strong>
          Setup, form cues, illustrations and a YouTube tutorial for each
          included dumbbell exercise.
        </li>
        <li>
          <strong>Food</strong>
          Daily calories and protein, optional carbs, fat and fibre, and saved
          meals you add in one tap.
        </li>
        <li>
          <strong>Progress</strong>
          Sessions by week, strength by exercise and your bodyweight trend.
        </li>
        {assistantEndpoint && (
          <li className="landing-assistant">
            <strong>Your AI assistant</strong>
            Set up a training plan with Claude, ChatGPT or another assistant
            that supports MCP connectors.
          </li>
        )}
      </ul>
      <p className="install-tip">
        Add this website to your home screen from your browser's share menu.
      </p>
    </main>
  );
}
const navigation = [
  {
    to: "/",
    name: "Week",
    icon: "week",
    paths: ["/", "/plan", "/workout", "/run", "/schedule"],
  },
  { to: "/guides", name: "Exercises", icon: "exercises", paths: ["/guides"] },
  { to: "/food", name: "Food", icon: "food", paths: ["/food"] },
  {
    to: "/progress",
    name: "Progress",
    icon: "progress",
    paths: ["/progress", "/history", "/body"],
  },
] satisfies {
  to: "/" | "/guides" | "/food" | "/progress";
  name: string;
  icon: IconName;
  paths: string[];
}[];
function browserTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
function Account({ owner }: { owner: string }) {
  const loadCloud = useServerFn(load);
  const saveCloud = useServerFn(save);
  // Requests carry the page's records contract. Saves also carry the owner
  // they were queued for, in case the sign-in changes before sending.
  const transport = useMemo<Transport>(
    () => ({
      load: (signal) => loadCloud({ data: { contract: appContract }, signal }),
      save: (request, owner, signal) =>
        saveCloud({ data: { request, contract: appContract, owner }, signal }),
    }),
    [loadCloud, saveCloud],
  );
  const sync = useSync(owner, transport);
  useEffect(() => {
    if (!sync.ready || sync.pending > 0) return;
    try {
      pruneRestOverrides(window.localStorage, owner, sync.records);
    } catch {
      // Ignore unavailable device storage.
    }
  }, [sync.ready, sync.pending, sync.records, owner]);
  const { assistantEndpoint, betaOpen } = useLoaderData({ from: "__root__" });
  const location = useLocation();
  const { date: selectedDate } = useSearch({ from: "/_app" });
  const settings =
    sync.settings?.kind === "settings" ? sync.settings : undefined;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const today = localDate(
    settings?.timezone ?? browserTimezone(),
    new Date(now),
  );
  const date = selectedDate || today;
  const [inputPending, setInputPending] = useState(false);
  const router = useRouter();
  useEffect(
    () =>
      // Move focus to the new page heading after in-app navigation.
      router.subscribe("onRendered", (event) => {
        if (!event.pathChanged || !event.fromLocation) return;
        const heading =
          document.querySelector(".content [data-page-focus]") ??
          document.querySelector(".content h1");
        if (heading instanceof HTMLElement) {
          heading.tabIndex = -1;
          heading.focus({ preventScroll: true });
        }
      }),
    [router],
  );
  return (
    <div className={settings ? "app-shell" : "app-shell app-shell--setup"}>
      <AgentBridge readSaveStatus={sync.readSaveStatus} />
      <ConfirmDialog />
      <PageRegion
        kind="banner"
        render={<header />}
        className="app-header"
        aria-label="App header"
      >
        <Button
          className="wordmark ket-brand"
          render={
            <Link
              to="/"
              search={{}}
              activeOptions={{ exact: true, includeSearch: false }}
            />
          }
        >
          <Ket />
          bent<span>/</span>fitness
        </Button>
        <div
          className="account-tools"
          data-feedback-private
          data-feedback-redact
        >
          <span
            className="sync-state"
            data-state={
              !sync.online
                ? "offline"
                : sync.saving
                  ? "busy"
                  : sync.error
                    ? "error"
                    : inputPending || sync.pending || !sync.ready
                      ? "busy"
                      : "saved"
            }
            role="status"
          >
            {!sync.online
              ? "Offline · pending on device"
              : sync.saving
                ? "Saving…"
                : sync.error
                  ? "Needs attention"
                  : inputPending
                    ? "Unsaved input on device"
                    : sync.pending
                      ? `${sync.pending} pending`
                      : sync.ready
                        ? "Saved"
                        : "Loading…"}
          </span>
          {settings && (
            <Button
              className="icon-button"
              aria-label="Settings"
              aria-current={
                location.pathname === "/settings" ? "page" : undefined
              }
              render={<Link to="/settings" search={{}} />}
            >
              <Icon name="settings" />
            </Button>
          )}
          <UserButton userProfileMode="navigation" userProfileUrl="/account" />
        </div>
      </PageRegion>
      {settings && (
        <PageRegion className="navigation" aria-label="Main navigation">
          {navigation.map((item) => (
            <Button
              key={item.to}
              aria-current={
                item.paths.includes(location.pathname) ? "page" : undefined
              }
              render={
                <Link
                  to={item.to}
                  search={{}}
                  activeOptions={{ exact: true }}
                />
              }
            >
              <Icon name={item.icon} />
              {item.name}
            </Button>
          ))}
        </PageRegion>
      )}
      <main className="content">
        {sync.error && (
          <div className="error" role="alert">
            <p>{sync.error}</p>
            {!sync.conflict && (
              <Button appearance="outline" onClick={() => void sync.retry()}>
                Retry connection
              </Button>
            )}
            <Button
              appearance="outline"
              onClick={() =>
                download("fitness-pending.json", sync.draftExport())
              }
            >
              Export pending changes
            </Button>
          </div>
        )}
        {sync.conflict && (
          <div className="card conflict" data-feedback-private>
            <h2>Review the conflict</h2>
            <p>
              Your device draft is kept until you choose. Export it first if you
              want to keep both versions.
            </p>
            <Disclosure summary="Cloud version">
              <pre>
                {JSON.stringify(sync.conflict.current?.data ?? null, null, 2)}
              </pre>
            </Disclosure>
            <Disclosure summary="Device changes">
              <pre>{sync.draftExport()}</pre>
            </Disclosure>
            <Button
              appearance="outline"
              data-agent-confirm="Replaces this record's changes on this device with the cloud version"
              onClick={() => void sync.useCloud()}
            >
              Use cloud version for this record
            </Button>
            <p>
              To keep parts of your draft, export it, load the cloud version,
              then enter your changes again.
            </p>
          </div>
        )}
        {!sync.ready ? (
          <div className="card">
            <h1>Opening your plan</h1>
            <p>
              Your account data loads from the server. Pending changes on this
              device stay available until they sync.
            </p>
          </div>
        ) : !settings ? (
          <Onboarding
            sync={sync}
            assistantAvailable={assistantEndpoint !== null}
            betaOpen={betaOpen}
          />
        ) : (
          <AccountContext.Provider
            value={{ sync, settings, date, today, owner, setInputPending }}
          >
            <Outlet />
          </AccountContext.Provider>
        )}
      </main>
    </div>
  );
}
export function HistoryScreen() {
  return <History />;
}
export function FoodScreen() {
  const { sync, date, settings } = useAccount();
  return <Nutrition key={date} sync={sync} date={date} settings={settings} />;
}
export function BodyScreen() {
  const { sync, date, settings } = useAccount();
  return <Bodyweight key={date} sync={sync} date={date} settings={settings} />;
}
export function SettingsScreen() {
  const { sync, settings } = useAccount();
  const { assistantEndpoint, betaOpen } = useLoaderData({ from: "__root__" });
  const revision =
    sync.records.find((record) => record.id === settingsId)?.revision ?? 0;
  return (
    <>
      <SettingsEditor
        key={sync.editorReset}
        section="profile"
        revision={revision}
        settings={settings}
        sync={sync}
      />
      <div className="setup-actions">
        {assistantEndpoint && (
          <Button
            appearance="outline"
            render={<Link to="/setup-assistant" search={{}} />}
          >
            {setupCopy.assistant}
          </Button>
        )}
        {betaOpen && (
          <Button appearance="outline" render={<Link to="/beta" />}>
            Join the iPhone beta
          </Button>
        )}
        <Button
          className="delete-account-button"
          appearance="outline"
          render={<Link to="/delete-account" />}
        >
          Delete account
        </Button>
      </div>
    </>
  );
}
export function ScheduleScreen() {
  const { sync, settings } = useAccount();
  const revision =
    sync.records.find((record) => record.id === settingsId)?.revision ?? 0;
  return (
    <SettingsEditor
      key={sync.editorReset}
      section="plan"
      revision={revision}
      settings={settings}
      sync={sync}
    />
  );
}
