import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { isClimateConfigured } from "@/lib/climate/settings";

export default function PrivacyPage() {
  const hasClimate = isClimateConfigured();
  return (
    <main className="mx-auto min-h-screen max-w-3xl px-6 py-16 sm:px-10">
      <Button asChild className="-ml-2" variant="ghost">
        <Link href="/">← Bent Drive Copilot</Link>
      </Button>
      <h1 className="mt-10 text-4xl font-semibold tracking-[-0.04em]">
        Privacy
      </h1>
      <Separator className="my-8" />
      <Card>
        <CardContent className="space-y-5 py-2 leading-7 text-muted-foreground">
          <p>
            Bent Drive Copilot stores encrypted Tesla OAuth tokens so an
            authenticated connection can read the vehicle information you
            authorize. It deletes them when you disconnect the app or your
            access is revoked.
          </p>
          <p>
            Vehicle responses are returned to the requesting MCP client. Tesla
            credentials and refresh tokens are never included in tool results or
            exposed to the AI model.
          </p>
          <p>
            To limit repeated requests, the service counts them per member and
            per network address. It stores a keyed code instead of the address.
            Counts older than two days and the tokens of expired connections are
            deleted when an app next connects or renews its access.
          </p>
          {hasClimate ? (
            <>
              <p>
                If you allow climate changes for an app, a separate approval
                service receives your Tesla access token with each request. It
                keeps the token in memory until the change is sent or the
                request ends, and never stores it.
              </p>
              <p>
                The approval service keeps your passkey&apos;s public key and a
                history of requests: the app&apos;s name, the change, the times
                and the result. It refers to the car by a keyed code instead of
                its VIN. Bent Drive Copilot also records that an app asked.
                These records are kept so that a change can be traced later.
              </p>
              <p>
                The service does not sell personal data and does not request
                vehicle-location permission. It requests Tesla&apos;s
                vehicle-command permission only if you allow climate changes.
              </p>
            </>
          ) : (
            <p>
              The read-only service does not sell personal data and does not
              request vehicle-location or vehicle-command permissions.
            </p>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
