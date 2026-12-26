# Climate signer

A small Go service that lets a person approve a climate change for their car with a passkey, then signs the change and sends it to the car once. Drive can ask for a change. Only the signer, on its own web address, can approve and send one.

It supports two changes:

- Set the cabin temperature, from 15 to 28 °C in steps of 0.5 °C.
- Turn Pet Mode on. Turn it off in the Tesla app or on the car's screen.

Commands are off until an operator runs `climate-signer commands on`.

To set it up, follow the [go-live guide](GO-LIVE.md).

## How a change is made

1. Drive sends a signed request that names the member, app, car and change. The signer checks its own owner list and limits, then reads the car's current climate mode from Tesla.
2. The signer returns an approval link. The page shows the car, the change, the app that asked and the time left. The member approves it with a passkey, or denies it.
3. The signer opens a session with the car and the connection for the command. It then reads the mode again and asks Drive whether the app still has access. Last, it checks the switch, the passkey and the time left, marks the request as being sent and sends one signed command.
4. The page and Drive show the result. If there is no clear answer, the result is unknown, and the car accepts no new requests until the member confirms on the signer's page that they checked it.

An approval covers one request with its exact values, and lasts two minutes. A command needs at least five seconds of that left when it is sent. It also has to leave within five seconds of the last look at the car's climate mode and two seconds of Drive's answer about access. The signer never sends a command a second time.

## Rules

| Rule            | Value                                                                                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Limits          | One open request, three in 10 minutes and 20 in 24 hours, for each car and each member. Every request counts, including ones that are denied or fail. |
| Temperature     | Refused while Pet Mode or Camp Mode is on, or when the car does not report its mode.                                                                  |
| Pet Mode        | Refused when it is already on or the mode is unknown. The page says so when it replaces Keep Climate On or Camp Mode.                                 |
| Sleeping car    | Refused. The signer does not wake the car.                                                                                                            |
| Restart         | Requests that were not sent are rejected. A request that was being sent has an unknown result.                                                        |
| Switched off    | Waiting requests and approvals are cancelled, and stay cancelled when commands are switched on again. If the switch cannot be read, commands are off. |
| Who can approve | A passkey enrolled on the signer for that member. The device must check the person with a fingerprint, face or PIN.                                   |

A successful result means the car accepted the change. It does not prove the cabin temperature. Check Pet Mode in the Tesla app before leaving a pet in the car.

## Settings

| Variable            | Content                                                                       |
| ------------------- | ----------------------------------------------------------------------------- |
| `SIGNER_CONFIG`     | The configuration below, as JSON.                                             |
| `TESLA_COMMAND_KEY` | The P-256 private key paired with the car, as PEM. It is only kept in memory. |
| `SIGNER_DATA_DIR`   | The folder for the database. The default is `/data`.                          |
| `PORT`              | The port to serve. The default is `8080`.                                     |

`SIGNER_CONFIG_FILE` and `TESLA_COMMAND_KEY_FILE` read the same content from a file.

```json
{
  "publicOrigin": "https://signer.example",
  "webPublicKey": "<from climate-signer new-web-key>",
  "grantCheckUrl": "https://drive.example/api/commands/grant",
  "teslaRegion": "na",
  "owners": [
    {
      "userId": "<Drive member ID>",
      "name": "Alex",
      "vehicles": [{ "vin": "TESTV1N0000000001", "name": "Family car" }]
    }
  ]
}
```

`teslaRegion` is `na`, `eu` or `cn`. The names are what the approval page shows. Passkeys belong to the host in `publicOrigin`, so changing the host means enrolling them again.

The service listens for plain HTTP behind a proxy that ends TLS. The proxy must set `X-Forwarded-Proto` itself and pass on the original `Host`. The signer refuses other requests. Run one copy, with one persistent data folder.

## Operator commands

Run these on the signer's host, against the same data folder. They take effect at once.

```sh
climate-signer commands status
climate-signer commands on
climate-signer commands off
climate-signer passkeys enroll --user <Drive member ID>
climate-signer passkeys list
climate-signer passkeys remove <passkey ID>
climate-signer log show
climate-signer log verify
climate-signer new-web-key
```

`commands off` cancels every request that has not been sent. If a change was already on its way, the command says so and returns once nothing else can leave.

`passkeys enroll` prints a code that adds one passkey within 10 minutes.

## Data

The database holds requests, enrolled passkeys, the switch and the log. It has no tokens, command keys or full VINs. Cars, apps, connections and grants appear as keyed references, next to the member ID and the app's name. Tesla tokens stay in memory until the request ends.

Each log entry includes the hash of the one before it, and the service also prints each hash to its output within a second or two, including those of operator commands. When it starts, it prints the newest hash, which covers every entry before it. `log verify` reports a changed, moved or missing entry. Compare its last hash with the service output to detect entries removed from the end.

## Development

Use the Go version in `go.mod`.

```sh
go vet ./...
go test -race ./...
SIGNER_BROWSER=1 go test -run TestInBrowser ./internal/signer
```

The tests use a pretend car, a pretend Fleet API and a software passkey. The browser test needs `bun install` at the repository root and Playwright's Chromium. Set `SCREENSHOT_DIR` to keep a picture of each page. `image-test.sh` checks a built container image.
