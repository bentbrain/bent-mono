import { useMemo, useState } from "react";
import { Ket } from "../components/ket";
import {
  createRootRoute,
  HeadContent,
  Scripts,
  Outlet,
  useRouterState,
} from "@tanstack/react-router";
import { ClerkProvider } from "@clerk/tanstack-react-start";
import { Button } from "@bent/ui/sdk/button";
import { readiness } from "../server/functions";
import { FeedbackToolbar } from "../components/feedback-toolbar";
import { isPublicPage } from "../public-pages";
import {
  PublicPage,
  PublicText,
  PublicTitle,
  Wordmark,
} from "../components/ui/public-page";
import css from "../styles.css?url";
import {
  readThemePreference,
  saveThemePreference,
  themeClass,
  type Appearance,
  type ThemePreference,
  themeColors,
  ThemePreferenceContext,
} from "../theme";
/** The appearances that get their own browser bar colour. */
const schemes: Appearance[] = ["light", "dark"];

export const Route = createRootRoute({
  beforeLoad: () => ({ theme: readThemePreference() }),
  loader: () => readiness(),
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1, viewport-fit=cover",
      },
      { title: "Fitness · bent.build" },
      {
        name: "description",
        content:
          "Private tracker for strength sessions, runs, food and bodyweight. Instructions for AI assistants are at /llms.txt.",
      },
      { name: "apple-mobile-web-app-capable", content: "yes" },
    ],
    links: [
      { rel: "stylesheet", href: css },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "icon", href: "/favicon.ico", sizes: "any" },
      {
        rel: "icon",
        type: "image/png",
        sizes: "32x32",
        href: "/favicon-32x32.png",
      },
      {
        rel: "icon",
        type: "image/png",
        sizes: "192x192",
        href: "/icon-192.png",
      },
      {
        rel: "apple-touch-icon",
        sizes: "180x180",
        href: "/apple-touch-icon.png",
      },
      {
        rel: "alternate",
        type: "text/plain",
        href: "/llms.txt",
        title: "Fitness for AI assistants",
      },
    ],
  }),
  component: Root,
  errorComponent: ({ reset }) => (
    <PublicPage>
      <Ket size={40} />
      <PublicTitle>We could not open your plan.</PublicTitle>
      <PublicText>
        Check your connection, then try again. Pending changes remain on this
        device.
      </PublicText>
      <Button onClick={() => reset()}>Try again</Button>
    </PublicPage>
  ),
});
function Root() {
  const { ready, accountServices } = Route.useLoaderData();
  const rendered = Route.useRouteContext().theme;
  // The server's cookie sets the first render; a change applies at once,
  // even offline, without reloading the page's data.
  const [theme, setTheme] = useState(rendered);
  const themeSetting = useMemo(
    () => ({
      theme,
      change: (next: ThemePreference) => {
        saveThemePreference(next);
        setTheme(next);
      },
    }),
    [theme],
  );
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return (
    <html lang="en" className={themeClass(theme)}>
      <head>
        <HeadContent />
        {/* The browser bar matches the header in each appearance. */}
        {schemes.map((scheme) => (
          <meta
            key={scheme}
            name="theme-color"
            media={`(prefers-color-scheme: ${scheme})`}
            data-scheme={scheme}
            content={themeColors[theme === "system" ? scheme : theme]}
          />
        ))}
      </head>
      <body>
        <ThemePreferenceContext.Provider value={themeSetting}>
          {isPublicPage(pathname) ? (
            <Outlet />
          ) : ready ||
            (accountServices &&
              pathname.replace(/\/$/, "") === "/delete-account") ? (
            <ClerkProvider
              appearance={{
                // Clerk's sign-in and account screens read the page's tokens,
                // so they follow the light or dark appearance.
                variables: {
                  colorPrimary: "var(--emphasis)",
                  colorPrimaryForeground: "var(--emphasis-foreground)",
                  colorBackground: "var(--card)",
                  colorForeground: "var(--card-foreground)",
                  colorMuted: "var(--muted)",
                  colorMutedForeground: "var(--muted-foreground)",
                  colorNeutral: "var(--foreground)",
                  colorInput: "var(--card)",
                  colorInputForeground: "var(--foreground)",
                  colorBorder: "var(--border-strong)",
                  colorRing: "var(--ring)",
                  colorDanger: "var(--destructive)",
                  colorSuccess: "var(--done)",
                  colorModalBackdrop: "var(--backdrop)",
                },
              }}
            >
              <Outlet />
            </ClerkProvider>
          ) : (
            <PublicPage>
              <Ket motion size={148} />
              <Wordmark slash={false} />
              <PublicTitle>Account services need setup.</PublicTitle>
              <PublicText>
                The app owner needs to configure authentication, the fitness
                database and account access.
              </PublicText>
            </PublicPage>
          )}
          <FeedbackToolbar />
        </ThemePreferenceContext.Provider>
        <Scripts />
      </body>
    </html>
  );
}
