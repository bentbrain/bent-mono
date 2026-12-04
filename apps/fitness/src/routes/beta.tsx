import {
  SignInButton,
  SignUpButton,
  useAuth,
} from "@clerk/tanstack-react-start";
import { Button } from "@bent/ui/sdk/button";
import { createFileRoute, Link, useLoaderData } from "@tanstack/react-router";
import { Ket } from "../components/ket";
import {
  ActionRow,
  plainLinkClass,
  PublicPage,
  PublicText,
  PublicTitle,
} from "../components/ui/public-page";
import { textLinkVariants } from "../components/ui/text-link";

export const Route = createFileRoute("/beta")({
  head: () => ({ meta: [{ title: "iPhone beta · bent Fitness" }] }),
  component: Beta,
});

function Beta() {
  const { isLoaded, userId } = useAuth();
  const { betaOpen, publicSignup } = useLoaderData({ from: "__root__" });
  return (
    <PublicPage>
      <Ket size={112} motion />
      <PublicTitle>Join the iPhone beta</PublicTitle>
      {betaOpen ? (
        <>
          <PublicText>
            Use your Fitness account to join in Apple TestFlight. Open the
            invitation on your iPhone to install bent Fitness, then sign in with
            the same account.
          </PublicText>
          {isLoaded ? (
            <ActionRow>
              {userId ? (
                <Button
                  appearance="primary"
                  render={<a href="/api/beta/join" />}
                >
                  Join in TestFlight
                </Button>
              ) : (
                <>
                  {publicSignup && (
                    <SignUpButton mode="modal" forceRedirectUrl="/beta">
                      <Button appearance="primary">Create account</Button>
                    </SignUpButton>
                  )}
                  <SignInButton mode="modal" forceRedirectUrl="/beta">
                    <Button appearance={publicSignup ? "outline" : "primary"}>
                      Sign in
                    </Button>
                  </SignInButton>
                </>
              )}
            </ActionRow>
          ) : (
            <PublicText role="status">Loading account…</PublicText>
          )}
        </>
      ) : (
        <PublicText>TestFlight enrollment is closed.</PublicText>
      )}
      <PublicText>
        <Link to="/privacy" className={textLinkVariants()}>
          Privacy policy
        </Link>
      </PublicText>
      <Button className={plainLinkClass} render={<Link to="/" search={{}} />}>
        {userId ? "Open Fitness" : "Back to Fitness"}
      </Button>
    </PublicPage>
  );
}
