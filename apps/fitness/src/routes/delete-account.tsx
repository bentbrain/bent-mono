import { Button } from "@bent/ui/sdk/button";
import {
  SignInButton,
  useAuth,
  useReverification,
  useUser,
} from "@clerk/tanstack-react-start";
import { isReverificationCancelledError } from "@clerk/shared/error";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { TextField } from "../components/fields";
import { deleteAccount } from "../server/account-functions";
import { clearAccountDrafts } from "../storage-keys";

export const Route = createFileRoute("/delete-account")({
  head: () => ({ meta: [{ title: "Delete account · bent Fitness" }] }),
  component: DeleteAccount,
});

function DeleteAccount() {
  const { userId, isLoaded, signOut } = useAuth();
  const { user } = useUser();
  const remove = useReverification(deleteAccount);
  const [confirmation, setConfirmation] = useState<{
    owner: string;
    text: string;
  } | null>(null);
  const input =
    confirmation && confirmation.owner === userId ? confirmation.text : "";
  const [busy, setBusy] = useState(false);
  const [deletedOwner, setDeletedOwner] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function confirm(owner: string) {
    if (input !== "DELETE" || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await remove({ data: { owner, confirmation: "DELETE" } });
      if ("deleted" in result && result.deleted) {
        setDeletedOwner(owner);
        try {
          clearAccountDrafts(localStorage, owner);
        } catch {
          setError(
            "Your account was deleted. Clear this website's data in your browser to remove local drafts.",
          );
        }
      } else {
        setError(
          "error" in result && result.error
            ? result.error
            : "Verify your sign-in and try again.",
        );
      }
    } catch (cause) {
      if (!isReverificationCancelledError(cause))
        setError(
          "Fitness could not confirm deletion. Check your connection and try again.",
        );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="landing" data-feedback-private>
      <h1>Delete account</h1>
      {deletedOwner ? (
        <p role="status">Your Fitness account and stored data were deleted.</p>
      ) : !isLoaded ? (
        <p role="status">Loading account…</p>
      ) : userId ? (
        <>
          {user?.primaryEmailAddress && (
            <p>
              Signed in as{" "}
              <strong>{user.primaryEmailAddress.emailAddress}</strong>.
            </p>
          )}
          <p>
            This permanently deletes your sign-in, training, food, photos and
            other data stored in Fitness. Fitness stops accepting sync from this
            account. Health records in Apple Health stay in Apple Health.
          </p>
          <p>
            Export anything you want to keep. To remove offline copies, sign out
            on your devices before deleting the account.
          </p>
          <form
            className="account-delete-form"
            onSubmit={(event) => {
              event.preventDefault();
              void confirm(userId);
            }}
          >
            <TextField
              label="Type DELETE to confirm"
              value={input}
              onValueChange={(text) => setConfirmation({ owner: userId, text })}
              autoComplete="off"
              spellCheck={false}
              maxLength={6}
              disabled={busy}
            />
            <div className="setup-actions">
              <Button
                className="delete-account-button"
                appearance="outline"
                type="submit"
                disabled={busy || input !== "DELETE"}
              >
                {busy ? "Deleting account…" : "Permanently delete account"}
              </Button>
            </div>
          </form>
        </>
      ) : (
        <>
          <p>Sign in with the Fitness account you want to delete.</p>
          <SignInButton mode="modal" forceRedirectUrl="/delete-account">
            <Button appearance="primary">Sign in</Button>
          </SignInButton>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {deletedOwner && userId === deletedOwner ? (
        <Button
          appearance="outline"
          onClick={() =>
            void signOut({ redirectUrl: "/" }).catch(() =>
              window.location.assign("/"),
            )
          }
        >
          Back to Fitness
        </Button>
      ) : (
        <Button className="text-link" render={<Link to="/" search={{}} />}>
          Back to Fitness
        </Button>
      )}
    </main>
  );
}
