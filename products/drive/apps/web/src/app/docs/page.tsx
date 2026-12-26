import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { isClimateConfigured } from "@/lib/climate/settings";

export default function DocsPage() {
  const hasClimate = isClimateConfigured();
  return (
    <main className="mx-auto min-h-screen max-w-3xl px-6 py-16 text-foreground sm:px-10">
      <Button asChild className="-ml-2" variant="ghost">
        <Link href="/">← Bent Drive Copilot</Link>
      </Button>
      <Badge className="mt-10 block w-fit" variant="outline">
        {hasClimate ? "Pilot" : "Read-only pilot"}
      </Badge>
      <h1 className="mt-4 text-4xl font-semibold tracking-[-0.04em]">
        Connection guide
      </h1>
      <p className="mt-4 max-w-2xl leading-7 text-muted-foreground">
        Connect ChatGPT to read your Tesla vehicle status. You need an invited
        GitHub account and a Tesla account. Adding a custom MCP server in
        ChatGPT depends on your plan and workspace settings; a workspace admin
        may need to allow it.
      </p>
      <Separator className="my-10" />

      <div className="grid gap-5">
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>MCP endpoint</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <code className="block overflow-x-auto rounded-lg border bg-background p-4 font-mono text-sm text-foreground">
              https://drive.bent.build/mcp
            </code>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Authentication</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="leading-7 text-muted-foreground">
            <p>
              Sign in with an invited GitHub account, confirm the app name and
              return address on the Bent Drive Copilot consent page, then
              authorize {hasClimate ? "that" : "read-only vehicle"} access on
              Tesla&apos;s site. The service uses OAuth 2.1 authorization-code
              flow with PKCE and dynamic client registration. Bent Drive Copilot
              issues separate, short-lived tokens to the MCP client.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Your connections</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="leading-7 text-muted-foreground">
            <p>
              See the apps you connected and disconnect them on the{" "}
              <Link
                className="text-foreground underline underline-offset-4"
                href="/connections"
              >
                connections page
              </Link>
              . A connection lasts up to 90 days, then you connect the app
              again.
              {hasClimate
                ? " It lasts up to 7 days if the app can ask for climate changes."
                : ""}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Available tools</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground">
            <ul className="list-disc space-y-2 pl-5 leading-7">
              <li>
                <code className="text-foreground">tesla_list_vehicles</code>{" "}
                lists vehicles connected by the current user.
              </li>
              <li>
                <code className="text-foreground">
                  tesla_get_vehicle_status
                </code>{" "}
                reads battery, range, charging, locks, climate and Sentry state.
              </li>
              {hasClimate ? (
                <>
                  <li>
                    <code className="text-foreground">
                      tesla_request_climate_change
                    </code>{" "}
                    asks you to approve a cabin temperature or Pet Mode.
                  </li>
                  <li>
                    <code className="text-foreground">
                      tesla_get_climate_request
                    </code>{" "}
                    reads what happened to a request from the same connection.
                  </li>
                </>
              ) : null}
            </ul>
          </CardContent>
        </Card>

        {hasClimate ? <ClimateCard /> : null}

        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Safety boundary</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="leading-7 text-muted-foreground">
            {hasClimate ? (
              <p>
                The service requests Tesla&apos;s vehicle-information scope, and
                its command scope only if you allow climate changes for an app.
                The only changes it sends are a cabin temperature and turning
                Pet Mode on, each approved with your passkey. It cannot unlock,
                start or move a vehicle.
              </p>
            ) : (
              <p>
                The service requests only Tesla&apos;s vehicle-information
                scope. It does not request command scopes and cannot unlock,
                start, move or otherwise control a vehicle.
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

function ClimateCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Climate changes</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 leading-7 text-muted-foreground">
        <p>
          An app can ask to set the cabin from 15 to 28 °C or to turn Pet Mode
          on, if you allowed it on the consent page. Open the link it gives you,
          check the car and the exact change, then approve with your passkey
          within two minutes. Each approval sends one change, once.
        </p>
        <p>
          A change that the car accepts does not prove the cabin temperature or
          that Pet Mode is running. Check Pet Mode in the Tesla app before you
          leave a pet in the car. Turn Pet Mode, Camp Mode and Keep Climate On
          off in the Tesla app or on the car&apos;s screen.
        </p>
        <p>
          Setting a temperature does not turn the climate system on, and is
          refused while Pet Mode or Camp Mode is on. A sleeping car is not woken
          for a request.
        </p>
        <p>
          See your requests and their results on the{" "}
          <Link
            className="text-foreground underline underline-offset-4"
            href="/commands"
          >
            climate changes page
          </Link>
          .
        </p>
      </CardContent>
    </Card>
  );
}
