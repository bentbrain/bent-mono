import { Button } from "@bent/ui/sdk/button";
import { useAuth } from "@clerk/tanstack-react-start";

export function AccountHandoffMismatch({ returnPath }: { returnPath: string }) {
  const { signOut } = useAuth();
  return (
    <main className="landing">
      <h1>Switch Fitness accounts</h1>
      <p>Sign in with the same Fitness account you use on your iPhone.</p>
      <Button
        appearance="primary"
        onClick={() => void signOut({ redirectUrl: returnPath })}
      >
        Sign out to switch accounts
      </Button>
    </main>
  );
}
