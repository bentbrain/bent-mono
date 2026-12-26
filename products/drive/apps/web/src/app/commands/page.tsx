import { UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { Effect, Result } from "effect";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  describeClimateChange,
  describeClimateRequest,
  describeClimateState,
} from "@/lib/climate/messages";
import { isClimateConfigured } from "@/lib/climate/settings";
import type { ClimateRequest } from "@/lib/climate/signer";
import {
  getClimateEligibility,
  listClimateRequests,
} from "@/lib/climate/signer";
import { AppConfigService } from "@/lib/config";
import { findActiveMemberId } from "@/lib/db/climate";
import { runApp } from "@/lib/runtime";

import type { Metadata } from "next";

export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  return isClimateConfigured()
    ? {
        title: "Climate changes · Bent Drive Copilot",
        robots: { index: false, follow: false },
      }
    : {};
}

export default async function CommandsPage() {
  if (!isClimateConfigured()) {
    notFound();
  }
  const { userId } = await auth.protect();
  const { climateSigner, memberId } = await runApp(
    Effect.gen(function* () {
      const config = yield* AppConfigService;
      return {
        climateSigner: config.climateSigner,
        memberId: config.climateSigner
          ? yield* findActiveMemberId(userId)
          : null,
      };
    }),
  );
  if (!climateSigner) {
    notFound();
  }
  const answer = memberId
    ? await runApp(
        Effect.result(
          Effect.all(
            {
              eligibility: getClimateEligibility(climateSigner, memberId),
              requests: listClimateRequests(climateSigner, memberId),
            },
            { concurrency: 2 },
          ),
        ),
      )
    : null;

  return (
    <main className="min-h-screen bg-background px-6 py-10 text-foreground">
      <div className="mx-auto max-w-2xl space-y-8">
        <header className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-primary">
              Bent Drive Copilot
            </p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight">
              Climate changes
            </h1>
          </div>
          <UserButton />
        </header>

        {answer === null ? (
          <Notice>Connect an app first. Its requests then appear here.</Notice>
        ) : Result.isFailure(answer) ? (
          <Notice>
            The approval service did not answer. Reload the page in a moment.
          </Notice>
        ) : (
          <>
            <SetupCard {...answer.success.eligibility} />
            <HistoryCard requests={answer.success.requests} />
          </>
        )}

        {memberId ? (
          <p className="text-sm text-muted-foreground">
            Your Drive member ID is{" "}
            <code className="font-mono break-all">{memberId}</code>. The owner
            needs it to set up climate changes for you.
          </p>
        ) : null}
        <Button asChild variant="outline">
          <Link href="/connections">Connections</Link>
        </Button>
      </div>
    </main>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-lg border bg-card px-4 py-3 text-sm">{children}</p>
  );
}

interface SetupCardProps {
  permitted: boolean;
  hasPasskey: boolean;
  commandsOn: boolean;
}

function SetupCard({ permitted, hasPasskey, commandsOn }: SetupCardProps) {
  const isReady = permitted && hasPasskey && commandsOn;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{isReady ? "Ready" : "Not ready yet"}</h2>
        </CardTitle>
        <CardDescription>
          {isReady
            ? "Apps that you allowed can ask to set the cabin temperature or turn Pet Mode on. You approve each request with your passkey."
            : "The owner sets this up on the approval service."}
        </CardDescription>
      </CardHeader>
      {isReady ? null : (
        <CardContent>
          <ul className="space-y-2 text-sm">
            <li>
              {permitted ? "Your car is set up." : "No car is set up for you."}
            </li>
            <li>
              {hasPasskey
                ? "Your passkey is set up."
                : "You have no passkey yet. Ask the owner for an enrolment code."}
            </li>
            <li>
              {commandsOn
                ? "Climate changes are switched on."
                : "Climate changes are switched off."}
            </li>
          </ul>
        </CardContent>
      )}
    </Card>
  );
}

function HistoryCard({ requests }: { requests: readonly ClimateRequest[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Requests</h2>
        </CardTitle>
        <CardDescription>
          The newest 50, from every app. Check Pet Mode in the Tesla app before
          you leave a pet in the car, and turn climate modes off there.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {requests.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            No app has asked for a change.
          </p>
        ) : (
          <ul className="divide-y">
            {requests.map((request) => (
              <HistoryItem key={request.reference} request={request} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function HistoryItem({ request }: { request: ClimateRequest }) {
  const link = request.approvalUrl ?? request.clearUrl;
  return (
    <li className="space-y-2 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{describeClimateChange(request)}</p>
        <Badge variant={request.clearUrl ? "destructive" : "outline"}>
          {describeClimateState(request)}
        </Badge>
      </div>
      <p className="text-sm break-words text-muted-foreground">
        {request.vehicle}, asked by {request.app},{" "}
        {formatTime(request.createdAt)}
      </p>
      <p className="text-sm text-muted-foreground">
        {describeClimateRequest(request)}
      </p>
      {link ? (
        <Button asChild size="sm" variant="outline">
          <a href={link}>
            {request.approvalUrl ? "Review and approve" : "I checked the car"}
          </a>
        </Button>
      ) : null}
    </li>
  );
}

function formatTime(date: Date): string {
  return new Intl.DateTimeFormat("en-AU", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Australia/Brisbane",
  }).format(date);
}
