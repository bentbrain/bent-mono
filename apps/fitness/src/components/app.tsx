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
import { useSync } from "../sync";
import type { Transport } from "../sync";
import { ChoiceField, download } from "./fields";
import { useChangeThemePreference, useThemePreference } from "../theme";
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
import { cn } from "@bent/ui/utils";
import { Alert, AlertDescription } from "./ui/alert";
import {
  ActionRow,
  deleteAccountClass,
  PublicPage,
  PublicText,
  PublicTitle,
  Wordmark,
} from "./ui/public-page";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./ui/card";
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
      <p className="mb-4 inline-flex items-center gap-2.5 px-gutter py-10">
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
    <PublicPage>
      <Ket motion size={148} />
      <Wordmark />
      <PublicTitle>
        Track strength sessions, runs, food and bodyweight.
      </PublicTitle>
      <ActionRow>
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
      </ActionRow>
      <PublicText className="text-[0.875rem]">
        {publicSignup
          ? "Your training and nutrition stay private."
          : "Access is by invitation."}
      </PublicText>
      <ul className="my-2 grid list-none grid-cols-2 gap-2.5 p-0">
        <li className={jobClass}>
          <strong className={jobTitleClass}>Week</strong>
          See what is planned each day and start the next session.
        </li>
        <li className={jobClass}>
          <strong className={jobTitleClass}>Exercises</strong>
          Setup, form cues, illustrations and a YouTube tutorial for each
          included dumbbell exercise.
        </li>
        <li className={jobClass}>
          <strong className={jobTitleClass}>Food</strong>
          Daily calories and protein, optional carbs, fat and fibre, and saved
          meals you add in one tap.
        </li>
        <li className={jobClass}>
          <strong className={jobTitleClass}>Progress</strong>
          Sessions by week, strength by exercise and your bodyweight trend.
        </li>
        {assistantEndpoint && (
          <li className={cn(jobClass, "col-span-full")}>
            <strong className={jobTitleClass}>Your AI assistant</strong>
            Set up a training plan with Claude, ChatGPT or another assistant
            that supports MCP connectors.
          </li>
        )}
      </ul>
      <PublicText className="text-[0.8125rem]">
        Add this website to your home screen from your browser's share menu.
      </PublicText>
    </PublicPage>
  );
}
/** A job on the landing page's list: what one part of the app does. */
const jobClass =
  "grid gap-1 rounded-lg border border-border bg-card p-4 text-[0.875rem] text-secondary-foreground shadow-card";
const jobTitleClass = "text-base text-foreground";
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
          document.querySelector("[data-slot=content] [data-page-focus]") ??
          document.querySelector("[data-slot=content] h1");
        if (heading instanceof HTMLElement) {
          heading.tabIndex = -1;
          heading.focus({ preventScroll: true });
        }
      }),
    [router],
  );
  const syncState = !sync.online
    ? "offline"
    : sync.saving
      ? "busy"
      : sync.error
        ? "error"
        : inputPending || sync.pending || !sync.ready
          ? "busy"
          : "saved";
  return (
    <div
      data-slot="app-shell"
      className={cn(
        "min-h-dvh",
        settings &&
          "lg:grid lg:grid-cols-[var(--width-sidebar)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]",
      )}
    >
      <AgentBridge readSaveStatus={sync.readSaveStatus} />
      <ConfirmDialog />
      <PageRegion
        kind="banner"
        render={<header />}
        className="sticky top-0 z-30 col-span-full flex h-[calc(var(--header)+env(safe-area-inset-top))] items-center justify-between gap-3 border-b border-ink-border bg-ink pt-[env(safe-area-inset-top)] pr-[max(var(--gutter),env(safe-area-inset-right))] pl-[max(var(--gutter),env(safe-area-inset-left))] text-ink-foreground"
        aria-label="App header"
      >
        <Button
          className="-mx-2 inline-flex min-h-11 flex-none items-center gap-2 rounded-md px-2 font-mono text-base font-semibold tracking-[-0.04em] text-ink-foreground no-underline lg:text-lg"
          render={
            <Link
              to="/"
              search={{}}
              activeOptions={{ exact: true, includeSearch: false }}
            />
          }
        >
          {/* Text only: each screen shows Ket once, in its page title. */}
          <span data-slot="app-brand">
            bent<span className="px-0.5 text-volt">/</span>fitness
          </span>
        </Button>
        <div
          data-slot="account-tools"
          className="flex min-w-0 items-center justify-end gap-1.5 sm:gap-2"
          data-feedback-private
          data-feedback-redact
        >
          <span
            data-slot="sync-state"
            className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-ink-foreground/10 px-2.5 py-1 text-xs leading-tight font-semibold text-ink-foreground before:size-1.5 before:flex-none before:rounded-full before:bg-done before:content-[''] data-[state=busy]:before:bg-pending data-[state=error]:bg-missed-soft data-[state=error]:text-missed-soft-foreground data-[state=error]:before:bg-missed data-[state=offline]:before:bg-pending"
            data-state={syncState}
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
              className="grid size-10 flex-none place-items-center rounded-full text-ink-foreground transition-colors hover:bg-ink-foreground/10 aria-[current=page]:bg-volt aria-[current=page]:text-volt-foreground"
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
        <PageRegion
          className="fixed inset-x-0 bottom-0 z-30 grid h-[calc(var(--tabbar)+env(safe-area-inset-bottom))] grid-cols-4 border-t border-ink-border bg-ink px-[max(0.5rem,env(safe-area-inset-left))] pt-1.5 pb-[env(safe-area-inset-bottom)] lg:static lg:block lg:h-auto lg:border-t-0 lg:border-r lg:p-0"
          aria-label="Main navigation"
        >
          <div className="contents lg:sticky lg:top-[calc(var(--header)+env(safe-area-inset-top))] lg:flex lg:flex-col lg:gap-1 lg:px-5 lg:py-6">
            {navigation.map((item) => (
              <Button
                key={item.to}
                className="group flex flex-col items-center justify-center gap-1 rounded-md text-[0.6875rem] font-semibold text-ink-muted no-underline transition-colors aria-[current=page]:text-ink-foreground lg:min-h-11 lg:flex-row lg:justify-start lg:gap-3 lg:px-3 lg:text-[0.9375rem] lg:hover:bg-ink-foreground/10 lg:hover:text-ink-foreground lg:aria-[current=page]:bg-volt lg:aria-[current=page]:text-volt-foreground"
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
                <span className="grid h-7 w-14 place-items-center rounded-full transition-colors group-aria-[current=page]:bg-volt group-aria-[current=page]:text-volt-foreground lg:size-auto lg:bg-transparent lg:group-aria-[current=page]:bg-transparent">
                  <Icon name={item.icon} />
                </span>
                {item.name}
              </Button>
            ))}
          </div>
        </PageRegion>
      )}
      <main
        data-slot="content"
        className={cn(
          "mx-auto w-full min-w-0 pt-6 pr-[max(var(--gutter),env(safe-area-inset-right))] pb-[calc(var(--tabbar)+env(safe-area-inset-bottom)+2.5rem)] pl-[max(var(--gutter),env(safe-area-inset-left))] lg:pt-8 lg:pb-16",
          settings ? "max-w-page" : "max-w-3xl",
        )}
      >
        {sync.error && (
          <Alert variant="missed" role="alert" className="mb-4">
            <AlertDescription>
              <p>{sync.error}</p>
              <div className="flex flex-wrap gap-2">
                {!sync.conflict && (
                  <Button
                    appearance="outline"
                    onClick={() => void sync.retry()}
                  >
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
            </AlertDescription>
          </Alert>
        )}
        {sync.conflict && (
          <Card className="mb-4" data-feedback-private>
            <CardHeader>
              <CardTitle level="h2">Review the conflict</CardTitle>
              <CardDescription>
                Your device draft is kept until you choose. Export it first if
                you want to keep both versions.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Disclosure className="mb-3" summary="Cloud version">
                <pre className={conflictCodeClass}>
                  {JSON.stringify(sync.conflict.current?.data ?? null, null, 2)}
                </pre>
              </Disclosure>
              <Disclosure className="mb-3" summary="Device changes">
                <pre className={conflictCodeClass}>{sync.draftExport()}</pre>
              </Disclosure>
            </CardContent>
            <CardFooter>
              <Button
                appearance="outline"
                data-agent-confirm="Replaces this record's changes on this device with the cloud version"
                onClick={() => void sync.useCloud()}
              >
                Use cloud version for this record
              </Button>
            </CardFooter>
            <p className="m-0 text-meta text-muted-foreground">
              To keep parts of your draft, export it, load the cloud version,
              then enter your changes again.
            </p>
          </Card>
        )}
        {!sync.ready ? (
          <Card>
            <CardHeader>
              <CardTitle level="h1" className="text-section-title">
                Opening your plan
              </CardTitle>
              <CardDescription>
                Your account data loads from the server. Pending changes on this
                device stay available until they sync.
              </CardDescription>
            </CardHeader>
          </Card>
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
/** A version of the conflicting record, as JSON. */
const conflictCodeClass =
  "my-3 max-h-60 overflow-auto rounded-sm bg-muted p-2.5 text-xs/[1.4] font-medium";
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
      <AppearanceSetting />
      <ActionRow className="my-4">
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
          className={deleteAccountClass}
          appearance="outline"
          render={<Link to="/delete-account" />}
        >
          Delete account
        </Button>
      </ActionRow>
    </>
  );
}
const themeChoices = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** Light, dark or the device's choice, kept in this browser. */
function AppearanceSetting() {
  const theme = useThemePreference();
  const changeTheme = useChangeThemePreference();
  return (
    <section aria-labelledby="appearance-heading" className="mt-8 grid gap-3">
      <div>
        <h2 id="appearance-heading" className="m-0 text-section-title">
          Appearance
        </h2>
        <p className="m-0 text-meta text-muted-foreground">
          System follows your device&apos;s light or dark setting. The choice
          applies in this browser.
        </p>
      </div>
      <ChoiceField
        label="Theme"
        items={themeChoices}
        value={theme}
        onValueChange={(value) => {
          if (value !== "system" && value !== "light" && value !== "dark")
            return;
          changeTheme(value);
        }}
      />
    </section>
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
