# Switching on climate changes

This guide is for the owner of a Drive deployment. It takes the [climate signer](README.md) from nothing to a first supervised change. Nothing can be sent to a car until step 9.

You need access to the Drive hosting project, the Tesla developer account and your DNS, a phone with the Tesla app and passkeys, and the car within reach.

Keep the private keys, VINs, member IDs, host names and the filled-in configuration out of Git.

## 1. Choose where the signer runs

The signer decides what reaches the car, so give it a host that Drive, its database and your AI tools cannot reach.

| Option                                               | Good for                                             | Consider                                                                                                                      |
| ---------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Small container host such as Fly.io.** Recommended | One small machine, one encrypted volume, managed TLS | Use a separate organisation or account with its own login and two-factor sign-in. Its administrators can use the command key. |
| Your own VPS                                         | Full control                                         | You keep the system, Docker and a TLS proxy such as Caddy up to date.                                                         |
| A computer at home                                   | Trying it out                                        | Avoid any computer where AI agents or other people's code run. They could read the key or switch commands on.                 |
| The hosting project that runs Drive                  | Nothing                                              | One break-in would then reach both sides, and the signer needs a permanent disk and a single running copy.                    |

The steps below use Fly.io. On another host, provide the same things: the container image, a permanent `/data` folder, two secrets, one running copy, and a proxy that ends TLS, sets `X-Forwarded-Proto` and passes on the host name.

Choose a permanent web address for the signer, for example `approve.example.com`. It must differ from Drive's address. Passkeys belong to it, so a later change means enrolling again.

## 2. Make the car command key

Tesla uses one P-256 key pair for each registered domain. Make it on a computer you trust, in a folder that is not synced or backed up:

```sh
umask 077
openssl ecparam -name prime256v1 -genkey -noout -out private-key.pem
openssl ec -in private-key.pem -pubout -out public-key.pem
```

- `private-key.pem` goes to the signer in step 5 and nowhere else. Afterwards, keep one offline copy in a password manager or delete it. A lost key can be replaced, and a copied one can command the car.
- `public-key.pem` is public. Put it in `products/drive/apps/web/public/.well-known/appspecific/com.tesla.3p.public-key.pem` and release Drive. Tesla reads it from the domain registered in your developer account, and it has to stay there.

If you replace an earlier public key, call Tesla's [partner account registration](https://developer.tesla.com/docs/fleet-api/endpoints/partner-endpoints#register) again for the domain, and delete the old key from the car's Locks screen if it was paired.

In the Tesla developer account, allow the app to request the `vehicle_cmds` scope.

## 3. Connect Drive to the signer

Make the key that Drive uses to talk to the signer. From `products/drive/services/climate-signer`:

```sh
go run . new-web-key
```

It prints a secret for Drive and a public key for the signer. Add these to Drive's production environment as sensitive values, then release Drive through its usual workflow:

| Variable                     | Value                                        |
| ---------------------------- | -------------------------------------------- |
| `CLIMATE_SIGNER_URL`         | The signer's address, `https://` and no path |
| `CLIMATE_SIGNER_SIGNING_KEY` | The secret from `new-web-key`                |

Drive now shows the climate wording. It offers the climate scope only to people on the signer's list. If a value is missing or wrong, Drive stays read-only and logs `climate.signer.settings_invalid`.

If you have never used this Drive deployment, connect an app to it first. This creates your member record, and the connection only reads. Then sign in and open `/commands`. It says that the approval service did not answer, and shows your Drive member ID. Copy the ID.

## 4. Write the signer's configuration

Save this as `signer.json` next to the private key, and fill it in:

```json
{
  "publicOrigin": "https://approve.example.com",
  "webPublicKey": "<public key from new-web-key>",
  "grantCheckUrl": "https://drive.bent.build/api/commands/grant",
  "teslaRegion": "na",
  "owners": [
    {
      "userId": "<your Drive member ID>",
      "name": "<your name>",
      "vehicles": [{ "vin": "<VIN>", "name": "<name of the car>" }]
    }
  ]
}
```

Use the region of the Tesla account: `na` for North America and Asia-Pacific, `eu` for Europe, the Middle East and Africa, or `cn` for China. It has to match Drive's `TESLA_FLEET_API_BASE_URL`. The names appear on the approval page.

## 5. Start the signer

Save this as `fly.toml` outside the repository, with your own app name and region:

```toml
app = "<app name>"
primary_region = "syd"

[http_service]
  internal_port = 8080
  force_https = true
  auto_stop_machines = "off"
  auto_start_machines = false
  min_machines_running = 1

  [[http_service.checks]]
    method = "GET"
    path = "/health"
    interval = "30s"
    timeout = "5s"

[deploy]
  strategy = "immediate"

[[mounts]]
  source = "signer_data"
  destination = "/data"

[[vm]]
  size = "shared-cpu-1x"
  memory = "256mb"
```

Then, from `products/drive/services/climate-signer` at a reviewed commit:

```sh
fly apps create <app name>
fly volumes create signer_data --app <app name> --region syd --size 1
fly secrets set --app <app name> --stage SIGNER_CONFIG=- < /path/to/signer.json
fly secrets set --app <app name> --stage TESLA_COMMAND_KEY=- < /path/to/private-key.pem
fly deploy --config /path/to/fly.toml --ha=false .
fly certs add approve.example.com --app <app name>
```

Add the DNS records that `fly certs add` shows. Run exactly one machine. A second one would have its own database and limits.

Check the result:

```sh
fly machine list --app <app name>
curl https://approve.example.com/health
fly ssh console --app <app name> -C "/climate-signer commands status"
```

They show one machine, `{"status":"ok"}` and `Commands are off.` The log also shows `commandKeyFingerprint`. It should match your key:

```sh
openssl pkey -pubin -in public-key.pem -outform DER | openssl dgst -sha256
```

Delete `signer.json` and `private-key.pem` from your computer once the signer runs, apart from the offline copy.

## 6. Pair the car

Cars built before 2021 as Model S or Model X do not use this kind of key, and the signer cannot send them commands.

1. On the phone with the Tesla app, open `https://tesla.com/_ak/<registered domain>?vin=<VIN>`. Use the domain from your Tesla developer account.
2. Check that the Tesla app shows your domain, then approve. The car has to be online and near the phone.
3. In the car, open **Controls > Locks**. The key appears with your domain.

## 7. Enrol your passkey

```sh
fly ssh console --app <app name> -C "/climate-signer passkeys enroll --user <your Drive member ID>"
```

Open the address it prints on the phone you will approve with, enter the code and create the passkey. The code works once and for 10 minutes. Never pass it on in a chat with an AI tool. Check the result:

```sh
fly ssh console --app <app name> -C "/climate-signer passkeys list"
```

Enrol a second device the same way if you want a spare. Your passkey is only as safe as the account that syncs it, so protect that account with two-factor sign-in.

## 8. Connect an app again

Existing connections stay read-only. If your app lets you choose scopes, enter both `tesla.read` and `tesla.climate`. Connect the app to Drive again and tick **Also let this app ask for climate changes** on the consent page. Tesla then asks for permission to send vehicle commands. The connection ends after 7 days.

`/commands` should now show that your car and passkey are set up and that climate changes are switched off.

## 9. Make a supervised first change

Do this next to the car while it is awake, parked and empty. Keep the Tesla app open. The signer takes three requests in 10 minutes, including denied ones. If Drive says the limit is reached, wait before the next step.

1. Ask the app to set the cabin to 21 °C while commands are off. It should say that climate changes are switched off.
2. Switch commands on:

   ```sh
   fly ssh console --app <app name> -C "/climate-signer commands on"
   ```

3. Ask again. Open the link, check the car, the change and the app, and choose **Deny**. The car must not change.
4. Ask for a temperature that differs from the current one, and approve it. Compare the car's setting with the approval page.
5. Turn Pet Mode off if it is on, ask for Pet Mode and approve it. Check in the Tesla app and on the car's screen that Pet Mode is on. Ask for a temperature. It should be refused.
6. Turn Pet Mode off in the Tesla app.
7. Read the log, and compare its last hash with the newest `log entry` in the service output:

   ```sh
   fly ssh console --app <app name> -C "/climate-signer log show"
   fly logs --app <app name> --no-tail
   ```

If anything differs from what you approved, switch commands off and leave them off.

An accepted change does not prove the cabin temperature. Before you leave a pet in the car, always check Pet Mode in the Tesla app.

## Stop everything quickly

Any one of these is enough. Start with the first.

1. **Switch commands off.** Waiting requests are cancelled for good, and Drive does not need a release.

   ```sh
   fly ssh console --app <app name> -C "/climate-signer commands off"
   ```

2. **Stop the machine.** `fly machine stop <machine ID> --app <app name>`. A change that was being sent then shows an unknown result.
3. **Delete the key in the car** under **Controls > Locks**. This works without the signer, Drive or Tesla's website.
4. **Remove the app's access in your Tesla account.** Drive can then no longer read the car either.

Disconnecting an app at `/connections` stops only that app. Its waiting requests can no longer be sent.

If a private key may have been copied, delete the key in the car first, then start again from step 2.

## Look after it

- Update the signer by deploying a reviewed commit with the same command as in step 5. Requests that were waiting are rejected, and the switch keeps its position.
- To change people, cars or names, set `SIGNER_CONFIG` again and deploy.
- To replace the key between Drive and the signer, run `new-web-key`, then set the public key on the signer and the secret in Drive. Requests fail until both have the new value.
- Never put a volume snapshot back into service. It brings back the switch and the passkeys of its day, including passkeys that you removed. If the volume is lost, delete the machine and what is left of the volume, then repeat the volume and deploy commands from step 5 and enrol again as in step 7. The new signer starts switched off and without passkeys. It also has no record of an earlier unknown result, so check the car in the Tesla app before you switch commands on.

## Remove it

1. Switch commands off.
2. Delete the key in the car.
3. Remove `CLIMATE_SIGNER_URL` and `CLIMATE_SIGNER_SIGNING_KEY` from Drive and release it. The climate tools, scope and wording disappear, and apps that had the scope keep read access until their connection ends.
4. Save `log show` if you want to keep the history, then run `fly apps destroy <app name>`. This deletes the database and its secrets.
5. Delete the passkey for the signer's address from your devices, and any offline copy of the command key.
6. Remove `vehicle_cmds` from the app in the Tesla developer account. Keep the public key file, because Tesla needs it for the registered domain.
