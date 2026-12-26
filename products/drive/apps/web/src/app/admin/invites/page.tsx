import { UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { Effect, Result } from "effect";
import { redirect } from "next/navigation";

import { ConfirmActionButton } from "@/components/confirm-action-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AppConfigService } from "@/lib/config";
import { listInvites, listMembers } from "@/lib/db/store";
import { requireAdminIdentity } from "@/lib/identity";
import { describeGithubAccount } from "@/lib/invites";
import { runApp } from "@/lib/runtime";

import { adminResultMessage } from "./result";

interface InvitesPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function InvitesPage({ searchParams }: InvitesPageProps) {
  await auth.protect();
  const access = await runApp(Effect.result(requireAdminIdentity));
  if (Result.isFailure(access)) {
    redirect("/");
  }
  const { invites, members } = await runApp(
    Effect.gen(function* () {
      const config = yield* AppConfigService;
      return {
        invites: yield* listInvites,
        members: yield* listMembers(config.accessPolicy),
      };
    }),
  );
  const message = adminResultMessage((await searchParams).result);

  return (
    <main className="min-h-screen bg-background px-6 py-10 text-foreground">
      <div className="mx-auto max-w-5xl space-y-8">
        <header className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-primary">
              Bent Drive Copilot
            </p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight">
              Access
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Invited GitHub accounts can connect their own Tesla account.
            </p>
          </div>
          <UserButton />
        </header>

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
            <CardTitle>Invite a tester</CardTitle>
            <CardDescription>
              Use a GitHub account ID when you know it, because usernames can
              change hands. Inviting a revoked person again restores their
              access.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              action="/admin/invites/create"
              className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem_auto]"
              method="post"
            >
              <div className="grid gap-2">
                <Label htmlFor="githubAccount">GitHub username or ID</Label>
                <Input
                  autoCapitalize="none"
                  autoComplete="off"
                  id="githubAccount"
                  name="githubAccount"
                  placeholder="octocat"
                  required
                  type="text"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="expiresInDays">Expires in days</Label>
                <Input
                  defaultValue="14"
                  id="expiresInDays"
                  max="365"
                  min="1"
                  name="expiresInDays"
                  required
                  type="number"
                />
              </div>
              <Button className="self-end" type="submit">
                Add invite
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Members</CardTitle>
            <CardDescription>
              Everyone who has signed in with access. Revoking a member ends
              their MCP sessions.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>GitHub user</TableHead>
                  <TableHead>GitHub ID</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((member) => (
                  <TableRow key={member.id}>
                    <TableCell className="font-medium">
                      {member.githubUsername === null
                        ? "Unknown"
                        : `@${member.githubUsername}`}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {member.githubUserId ?? "Unknown"}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          member.status === "revoked" ? "outline" : "secondary"
                        }
                      >
                        {member.isAdmin ? "administrator" : member.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {member.isAdmin || member.status === "revoked" ? null : (
                        <ConfirmActionButton
                          {...revokeAccess(
                            member.githubUsername === null
                              ? "This member"
                              : `@${member.githubUsername}`,
                          )}
                          action={`/admin/members/${member.id}/revoke`}
                        />
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Invites</CardTitle>
            <CardDescription>
              Revoking an invite also revokes the member who accepted it.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>GitHub user</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invites.length === 0 ? (
                  <TableRow>
                    <TableCell
                      className="py-10 text-center text-muted-foreground"
                      colSpan={4}
                    >
                      No testers have been invited yet.
                    </TableCell>
                  </TableRow>
                ) : (
                  invites.map((invite) => (
                    <TableRow key={invite.id}>
                      <TableCell className="font-medium">
                        {describeGithubAccount(invite.githubAccount)}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            invite.status === "revoked"
                              ? "outline"
                              : "secondary"
                          }
                        >
                          {invite.status}
                        </Badge>
                      </TableCell>
                      <TableCell>{formatDate(invite.expiresAtEpoch)}</TableCell>
                      <TableCell className="text-right">
                        {invite.status === "revoked" ? null : (
                          <ConfirmActionButton
                            {...revokeAccess(
                              describeGithubAccount(
                                invite.githubAccount,
                                "This person",
                              ),
                            )}
                            action={`/admin/invites/${invite.id}/revoke`}
                          />
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

function revokeAccess(account: string) {
  return {
    label: "Revoke",
    title: "Revoke access?",
    description: `${account} can no longer connect, and their MCP sessions end now. To restore access, invite them again.`,
    confirmLabel: "Revoke access",
  };
}

function formatDate(epochSeconds: number): string {
  return new Intl.DateTimeFormat("en-AU", {
    dateStyle: "medium",
    timeZone: "Australia/Brisbane",
  }).format(new Date(epochSeconds * 1_000));
}
