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
import css from "../styles.css?url";
export const Route = createRootRoute({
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
      { name: "theme-color", content: "#0647ff" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
    ],
    links: [
      { rel: "stylesheet", href: css },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "icon", href: "/icon.svg" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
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
    <main className="landing">
      <Ket size={40} />
      <h1>We could not open your plan.</h1>
      <p>
        Check your connection, then try again. Pending changes remain on this
        device.
      </p>
      <Button onClick={() => reset()}>Try again</Button>
    </main>
  ),
});
function Root() {
  const { ready, accountServices } = Route.useLoaderData();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {isPublicPage(pathname) ? (
          <Outlet />
        ) : ready ||
          (accountServices &&
            pathname.replace(/\/$/, "") === "/delete-account") ? (
          <ClerkProvider>
            <Outlet />
          </ClerkProvider>
        ) : (
          <main className="landing">
            <Ket motion size={148} />
            <div className="wordmark">bent/fitness</div>
            <h1>Account services need setup.</h1>
            <p>
              The app owner needs to configure authentication, the fitness
              database and account access.
            </p>
          </main>
        )}
        <FeedbackToolbar />
        <Scripts />
      </body>
    </html>
  );
}
