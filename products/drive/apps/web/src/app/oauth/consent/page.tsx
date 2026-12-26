import { UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { Effect, Result } from "effect";

import { AppConfigService } from "@/lib/config";
import { getOAuthClient } from "@/lib/db/store";
import {
  consentCsrfToken,
  isAllowedOAuthRedirect,
  openConsentTicket,
} from "@/lib/oauth";
import { runApp } from "@/lib/runtime";

import { ConsentCard, ConsentUnavailableCard } from "./consent-card";

import type { Metadata } from "next";
import type * as React from "react";

export const metadata: Metadata = {
  title: "Allow access · Bent Drive Copilot",
  robots: { index: false, follow: false },
};

interface ConsentPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ConsentPage({ searchParams }: ConsentPageProps) {
  const { userId, sessionId } = await auth.protect();
  const { ticket } = await searchParams;
  if (typeof ticket !== "string" || !sessionId) {
    return (
      <ConsentShell>
        <ConsentUnavailableCard />
      </ConsentShell>
    );
  }

  const result = await runApp(
    Effect.result(
      Effect.gen(function* () {
        const config = yield* AppConfigService;
        const consent = yield* Effect.try(() =>
          openConsentTicket(ticket, config),
        );
        if (consent.clerkUserId !== userId) {
          return null;
        }
        const client = yield* getOAuthClient(consent.request.clientId);
        if (
          !client?.redirectUris.includes(consent.request.redirectUri) ||
          !isAllowedOAuthRedirect(
            consent.request.redirectUri,
            config.allowLocalOAuthRedirects,
          )
        ) {
          return null;
        }
        return {
          client,
          redirectUrl: new URL(consent.request.redirectUri),
          scopes: consent.request.scopes.split(" "),
          csrfToken: consentCsrfToken(ticket, sessionId, config),
        };
      }),
    ),
  );
  if (Result.isFailure(result) || result.success === null) {
    return (
      <ConsentShell>
        <ConsentUnavailableCard />
      </ConsentShell>
    );
  }
  const { client, redirectUrl, scopes, csrfToken } = result.success;

  return (
    <ConsentShell>
      <ConsentCard
        clientName={client.clientName}
        csrfToken={csrfToken}
        redirectUrl={redirectUrl}
        registeredAt={client.createdAt}
        scopes={scopes}
        ticket={ticket}
      />
    </ConsentShell>
  );
}

function ConsentShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-screen bg-background px-6 py-10 text-foreground">
      <div className="mx-auto max-w-xl space-y-8">
        <header className="flex items-center justify-between gap-4">
          <p className="text-sm font-medium text-primary">Bent Drive Copilot</p>
          <UserButton />
        </header>
        {children}
      </div>
    </main>
  );
}
