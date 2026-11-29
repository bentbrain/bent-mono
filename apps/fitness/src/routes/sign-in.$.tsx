import { Pebble } from "../components/pebble";
import { createFileRoute } from "@tanstack/react-router";
import { SignIn } from "@clerk/tanstack-react-start";
export const Route = createFileRoute("/sign-in/$")({
  component: () => (
    <main className="auth-page">
      <Pebble motion size={112} />
      <SignIn
        routing="path"
        path="/sign-in"
        signUpUrl="/sign-up"
        forceRedirectUrl="/"
      />
    </main>
  ),
});
