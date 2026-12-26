import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { climateScope, describeScope } from "@/lib/scopes";

interface ConsentCardProps {
  clientName: string | null;
  redirectUrl: URL;
  registeredAt: Date;
  scopes: readonly string[];
  /** Where climate changes are approved. Null when they are not offered. */
  signerHost: string | null;
  ticket: string;
  csrfToken: string;
}

export function ConsentCard({
  clientName,
  redirectUrl,
  registeredAt,
  scopes,
  signerHost,
  ticket,
  csrfToken,
}: ConsentCardProps) {
  // Never offer access that this page cannot explain.
  const access = scopes.map((scope) => ({
    scope,
    description: describeScope(scope),
  }));
  if (access.some(({ description }) => description === undefined)) {
    return <ConsentUnavailableCard />;
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="text-xl font-semibold tracking-tight">
            Allow this app to read your Tesla data?
          </h1>
        </CardTitle>
        <CardDescription>
          Continue only if you started this connection yourself, for example by
          adding Bent Drive Copilot as a connector in ChatGPT.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <dl className="grid gap-4 text-sm">
          <div className="grid gap-1">
            <dt className="text-muted-foreground">App name</dt>
            <dd className="font-medium break-words">
              {clientName ?? "No name provided"}
            </dd>
            <dd className="text-xs text-muted-foreground">
              The app chose this name when it registered.
            </dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">Returns you to</dt>
            <dd className="font-medium">{redirectUrl.host}</dd>
            <dd className="font-mono text-xs break-all text-muted-foreground">
              {redirectUrl.href}
            </dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">Registered</dt>
            <dd className="font-medium">{formatDate(registeredAt)}</dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">Access requested</dt>
            {access.map(({ scope, description }) => (
              <dd className="font-medium" key={scope}>
                {description}{" "}
                <span className="font-mono text-xs text-muted-foreground">
                  ({scope})
                </span>
              </dd>
            ))}
          </div>
        </dl>
        <Separator />
        <p className="text-sm text-muted-foreground">
          If you allow access, Tesla asks you to sign in and approve{" "}
          {signerHost ? "it" : "read-only vehicle access"}. The app then
          receives a Bent Drive Copilot token for your account.
        </p>
        <form action="/oauth/authorize" className="space-y-5" method="post">
          <input name="ticket" type="hidden" value={ticket} />
          <input name="csrf_token" type="hidden" value={csrfToken} />
          {signerHost ? <ClimateChoice signerHost={signerHost} /> : null}
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button
              name="decision"
              type="submit"
              value="deny"
              variant="outline"
            >
              Deny
            </Button>
            <Button name="decision" type="submit" value="approve">
              Allow and continue to Tesla
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export function ConsentUnavailableCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="text-xl font-semibold tracking-tight">
            This authorization request is no longer valid
          </h1>
        </CardTitle>
        <CardDescription>
          The request expired or belongs to a different account. Start the
          connection again from the app you are connecting.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

function ClimateChoice({ signerHost }: { signerHost: string }) {
  return (
    <div className="flex gap-3 rounded-lg border p-4">
      <Checkbox
        aria-describedby="climate-details"
        id="climate"
        name="climate"
        value="on"
      />
      <div className="space-y-2 text-sm">
        <Label className="leading-snug" htmlFor="climate">
          Also let this app ask for climate changes
        </Label>
        <div className="space-y-2 text-muted-foreground" id="climate-details">
          <p>
            {describeScope(climateScope)} on{" "}
            <span className="font-medium break-words text-foreground">
              {signerHost}
            </span>
            . Nothing reaches the car without it.
          </p>
          <p>
            Tesla will ask you to allow vehicle commands. That permission covers
            more than climate, and Bent Drive Copilot uses it only for these two
            changes.
          </p>
          <p>The connection then ends after 7 days.</p>
        </div>
      </div>
    </div>
  );
}

function formatDate(date: Date): string {
  return new Intl.DateTimeFormat("en-AU", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Australia/Brisbane",
  }).format(date);
}
