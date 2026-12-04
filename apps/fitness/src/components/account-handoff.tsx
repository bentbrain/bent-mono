import { Button } from "@bent/ui/sdk/button";
import { useAuth } from "@clerk/tanstack-react-start";
import { PublicPage, PublicText, PublicTitle } from "./ui/public-page";

export function AccountHandoffMismatch({ returnPath }: { returnPath: string }) {
  const { signOut } = useAuth();
  return (
    <PublicPage>
      <PublicTitle>Switch Fitness accounts</PublicTitle>
      <PublicText>
        Sign in with the same Fitness account you use on your iPhone.
      </PublicText>
      <Button
        className="justify-self-start"
        appearance="primary"
        onClick={() => void signOut({ redirectUrl: returnPath })}
      >
        Sign out to switch accounts
      </Button>
    </PublicPage>
  );
}
