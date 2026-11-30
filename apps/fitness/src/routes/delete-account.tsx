import { Button } from "@bent/ui/sdk/button";
import {
  SignInButton,
  useAuth,
  useReverification,
  useUser,
} from "@clerk/tanstack-react-start";
import { isReverificationCancelledError } from "@clerk/shared/error";
import { createFileRoute, Link } from "@tanstack/react-router";
import { z } from "zod";
import { useEffect, useState } from "react";
import { AccountHandoffMismatch } from "../components/account-handoff";
import { TextField } from "../components/fields";
import {
  pendingDeletionOwner,
  deleteAccount,
  deletionReceipt,
} from "../server/account-functions";
import { clearAccountDrafts } from "../storage-keys";

const handoff = z.object({
  owner: z.string().startsWith("user_").max(255).optional().catch(undefined),
  scheme: z
    .enum(["build.bent.fitness", "build.bent.fitness.dev"])
    .optional()
    .catch(undefined),
  state: z
    .string()
    .regex(/^[a-f0-9]{48}$/)
    .optional()
    .catch(undefined),
});

export const Route = createFileRoute("/delete-account")({
  head: () => ({ meta: [{ title: "Delete account · bent Fitness" }] }),
  validateSearch: handoff,
  loaderDeps: ({ search: { owner, state } }) => ({ owner, state }),
  loader: async ({ deps: { owner, state } }) => {
    const receipt =
      owner && state ? await deletionReceipt({ data: { owner, state } }) : null;
    return {
      recovered:
        receipt && owner ? { owner, complete: receipt.complete } : null,
      pendingOwner: receipt ? null : await pendingDeletionOwner(),
    };
  },
  component: DeleteAccount,
});

function DeleteAccount() {
  const { userId, isLoaded, signOut } = useAuth();
  const { user } = useUser();
  const expected = Route.useSearch();
  const { recovered, pendingOwner } = Route.useLoaderData();
  const search = new URLSearchParams();
  if (expected.owner) search.set("owner", expected.owner);
  if (expected.scheme) search.set("scheme", expected.scheme);
  if (expected.state) search.set("state", expected.state);
  const returnPath = search.size
    ? `/delete-account?${search}`
    : "/delete-account";
  const nativeReturn =
    expected.owner && expected.scheme && expected.state
      ? `${expected.scheme}://account-deleted?state=${expected.state}`
      : null;
  const remove = useReverification(deleteAccount);
  const [confirmation, setConfirmation] = useState<{
    owner: string;
    text: string;
  } | null>(null);
  const input =
    confirmation && confirmation.owner === userId ? confirmation.text : "";
  const [busy, setBusy] = useState(false);
  const [submittedOutcome, setOutcome] = useState<{
    owner: string;
    complete: boolean;
  } | null>(null);
  const outcome = submittedOutcome ?? recovered;
  const pending = Boolean(pendingOwner && pendingOwner === userId);
  const accepted = Boolean(outcome || pending);
  const showNativeReturn =
    nativeReturn &&
    (outcome
      ? outcome.owner === expected.owner
      : pending && userId === expected.owner);
  const [error, setError] = useState("");

  const recoveredOwner = recovered?.owner;
  useEffect(() => {
    if (!recoveredOwner) return;
    try {
      clearAccountDrafts(localStorage, recoveredOwner);
    } catch {
      setError(
        "Clear this website's data in your browser to remove local drafts.",
      );
    }
  }, [recoveredOwner]);

  async function confirm(owner: string) {
    if (
      input !== "DELETE" ||
      busy ||
      user?.id !== owner ||
      (expected.owner && expected.owner !== owner)
    )
      return;
    setBusy(true);
    setError("");
    try {
      const existingState =
        expected.owner === owner ? expected.state : undefined;
      const state =
        existingState ??
        Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
      if (!existingState) {
        const query = new URLSearchParams({ owner, state });
        window.history.replaceState(
          window.history.state,
          "",
          `/delete-account?${query}`,
        );
      }
      const result = await remove({
        data: { owner, state, confirmation: "DELETE" },
      });
      if (
        ("deleted" in result && result.deleted) ||
        ("pending" in result && result.pending)
      ) {
        setOutcome({ owner, complete: Boolean(result.deleted) });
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

  if (
    !outcome &&
    isLoaded &&
    userId &&
    expected.owner &&
    userId !== expected.owner
  )
    return <AccountHandoffMismatch returnPath={returnPath} />;

  return (
    <main className="landing" data-feedback-private>
      <h1>Delete account</h1>
      {accepted ? (
        <>
          <p role="status">
            {outcome?.complete
              ? "Your Fitness account and stored data were deleted."
              : "Your stored Fitness data was deleted. Fitness will retry deleting your sign-in each day."}
          </p>
          {showNativeReturn && nativeReturn && (
            <Button appearance="primary" render={<a href={nativeReturn} />}>
              Return to bent Fitness and clear this iPhone
            </Button>
          )}
        </>
      ) : !isLoaded ? (
        <p role="status">Loading account…</p>
      ) : userId && user?.id !== userId ? (
        <p role="status">Checking your account…</p>
      ) : userId ? (
        <>
          <p>
            Signed in as{" "}
            <strong>{user?.primaryEmailAddress?.emailAddress ?? userId}</strong>
            .
          </p>
          <p>
            This permanently deletes your sign-in, training, food, photos and
            other data stored in Fitness. Fitness stops accepting sync from this
            account. Health records in Apple Health stay in Apple Health.
          </p>
          <p>
            Export anything you want to keep. To remove offline copies, sign out
            of the iPhone app and clear Fitness site data in other browsers.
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
          <SignInButton mode="modal" forceRedirectUrl={returnPath}>
            <Button appearance="primary">Sign in</Button>
          </SignInButton>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {outcome?.complete && userId === outcome.owner ? (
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
