import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";

interface ConsentCardProps {
  clientName: string | null;
  redirectUrl: URL;
  registeredAt: Date;
  scopes: readonly string[];
  ticket: string;
  csrfToken: string;
}

export function ConsentCard({
  clientName,
  redirectUrl,
  registeredAt,
  scopes,
  ticket,
  csrfToken,
}: ConsentCardProps) {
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
            {scopes.map((scope) => (
              <dd className="font-medium" key={scope}>
                {describeScope(scope)}{" "}
                <span className="font-mono text-xs text-muted-foreground">
                  ({scope})
                </span>
              </dd>
            ))}
          </div>
        </dl>
        <Separator />
        <p className="text-sm text-muted-foreground">
          If you allow access, Tesla asks you to sign in and approve read-only
          vehicle access. The app then receives a Bent Drive Copilot token for
          your account.
        </p>
        <form
          action="/oauth/authorize"
          className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end"
          method="post"
        >
          <input name="ticket" type="hidden" value={ticket} />
          <input name="csrf_token" type="hidden" value={csrfToken} />
          <Button name="decision" type="submit" value="deny" variant="outline">
            Deny
          </Button>
          <Button name="decision" type="submit" value="approve">
            Allow and continue to Tesla
          </Button>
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

function describeScope(scope: string): string {
  if (scope === "tesla.read") {
    return "Read your linked vehicles and their battery, range, charging, lock, cabin climate and Sentry status";
  }
  return scope;
}

function formatDate(date: Date): string {
  return new Intl.DateTimeFormat("en-AU", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Australia/Brisbane",
  }).format(date);
}
