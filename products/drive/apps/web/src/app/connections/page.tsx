import { UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { Effect } from "effect";
import Link from "next/link";

import { ConfirmActionButton } from "@/components/confirm-action-button";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AppConfigService } from "@/lib/config";
import { listConnections } from "@/lib/db/connections";
import { runApp } from "@/lib/runtime";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Connections · Bent Drive Copilot",
  robots: { index: false, follow: false },
};

const resultMessages = new Map([
  [
    "disconnected",
    "Disconnected. The app can no longer read your vehicles, and Bent Drive Copilot deleted its Tesla tokens.",
  ],
  ["not_found", "Nothing changed. That connection had already ended."],
]);

interface ConnectionsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ConnectionsPage({
  searchParams,
}: ConnectionsPageProps) {
  const { userId } = await auth.protect();
  const { connections, hasClimate } = await runApp(
    Effect.gen(function* () {
      const { climateSigner } = yield* AppConfigService;
      return {
        connections: yield* listConnections(userId),
        hasClimate: climateSigner !== null,
      };
    }),
  );
  const { result } = await searchParams;
  const message =
    typeof result === "string" ? resultMessages.get(result) : undefined;

  return (
    <main className="min-h-screen bg-background px-6 py-10 text-foreground">
      <div className="mx-auto max-w-2xl space-y-8">
        <header className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-primary">
              Bent Drive Copilot
            </p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight">
              Connections
            </h1>
          </div>
          <UserButton />
        </header>

        {hasClimate ? (
          <Button asChild variant="outline">
            <Link href="/commands">Climate changes</Link>
          </Button>
        ) : null}

        {message ? (
          <p
            className="rounded-lg border bg-card px-4 py-3 text-sm"
            role="status"
          >
            {message}
          </p>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>Apps that can read your Tesla</CardTitle>
            <CardDescription>
              Disconnecting an app ends its access and deletes the Tesla tokens
              held for it. You can also remove Bent Drive Copilot in your Tesla
              account.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {connections.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No apps are connected.
              </p>
            ) : (
              <ul className="divide-y">
                {connections.map((connection) => (
                  <li
                    className="flex items-center justify-between gap-4 py-3"
                    key={connection.id}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium break-words">
                        {connection.clientName ?? "Unnamed app"}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        Connected {formatDate(connection.connectedAt)}. Ends{" "}
                        {formatDate(connection.expiresAt)}.
                      </p>
                      {hasClimate ? (
                        <p className="text-sm text-muted-foreground">
                          {connection.canRequestClimate
                            ? "Can read your vehicles and ask for climate changes."
                            : "Can read your vehicles."}
                        </p>
                      ) : null}
                    </div>
                    <ConfirmActionButton
                      action={`/connections/${connection.id}/disconnect`}
                      confirmLabel="Disconnect"
                      description="The app can no longer read your vehicles. To use it again, connect it again from the app."
                      label="Disconnect"
                      title="Disconnect this app?"
                    />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

function formatDate(date: Date): string {
  return new Intl.DateTimeFormat("en-AU", {
    dateStyle: "medium",
    timeZone: "Australia/Brisbane",
  }).format(date);
}
