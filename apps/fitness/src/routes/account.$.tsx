import { createFileRoute, Link } from "@tanstack/react-router";
import {
  SignInButton,
  UserProfile,
  useAuth,
} from "@clerk/tanstack-react-start";
import { Button } from "@bent/ui/sdk/button";
import { plainLinkClass } from "../components/ui/public-page";

export const Route = createFileRoute("/account/$")({
  component: Account,
});

/** Manage account, with a URL for each page, such as /account/api-keys. */
function Account() {
  const { userId, isLoaded } = useAuth();
  if (!isLoaded)
    return <p className="mb-4 px-gutter py-10">Loading account…</p>;
  return (
    // Clerk's account panel keeps to the page's width.
    <main className="grid justify-items-start gap-4 px-gutter py-10 [&>.cl-rootBox]:max-w-full">
      <Button className={plainLinkClass} render={<Link to="/" search={{}} />}>
        Back to Fitness
      </Button>
      {userId ? (
        <>
          <UserProfile routing="path" path="/account" />
          <Button
            className={plainLinkClass}
            render={<Link to="/delete-account" />}
          >
            Delete account
          </Button>
        </>
      ) : (
        <SignInButton mode="modal">
          <Button appearance="primary">Sign in</Button>
        </SignInButton>
      )}
    </main>
  );
}
