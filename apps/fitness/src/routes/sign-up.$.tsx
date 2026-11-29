import { Pebble } from "../components/pebble";
import { createFileRoute } from "@tanstack/react-router";
import { SignUp } from "@clerk/tanstack-react-start";
export const Route = createFileRoute("/sign-up/$")({
  component: () => (
    <main className="auth-page">
      <Pebble expression="nudge" motion size={112} />
      <SignUp
        routing="path"
        path="/sign-up"
        signInUrl="/sign-in"
        forceRedirectUrl="/"
      />
    </main>
  ),
});
