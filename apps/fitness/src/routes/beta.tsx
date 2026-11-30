import {
  SignInButton,
  SignUpButton,
  useAuth,
} from "@clerk/tanstack-react-start";
import { Button } from "@bent/ui/sdk/button";
import { createFileRoute, Link, useLoaderData } from "@tanstack/react-router";
import { Ket } from "../components/ket";

export const Route = createFileRoute("/beta")({
  head: () => ({ meta: [{ title: "iPhone beta · bent Fitness" }] }),
  component: Beta,
});

function Beta() {
  const { isLoaded, userId } = useAuth();
  const { betaOpen, publicSignup } = useLoaderData({ from: "__root__" });
  return (
    <main className="landing">
      <Ket size={112} motion />
      <h1>Join the iPhone beta</h1>
      {betaOpen ? (
        <>
          <p>
            Use your Fitness account to join in Apple TestFlight. Open the
            invitation on your iPhone to install bent Fitness, then sign in with
            the same account.
          </p>
          {isLoaded ? (
            <div className="setup-actions">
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
            </div>
          ) : (
            <p role="status">Loading account…</p>
          )}
        </>
      ) : (
        <p>TestFlight enrollment is closed.</p>
      )}
      <p>
        <Link to="/privacy">Privacy policy</Link>
      </p>
      <Button className="text-link" render={<Link to="/" search={{}} />}>
        {userId ? "Open Fitness" : "Back to Fitness"}
      </Button>
    </main>
  );
}
