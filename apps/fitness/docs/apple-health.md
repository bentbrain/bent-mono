# Apple Health

Fitness imports weigh-ins and runs at `https://fitness.bent.build/api/health/import`. The iPhone app sends both with its own device key. A script can send both with an API key from Manage account → API keys. An Apple Shortcut can only read weigh-ins, so it sends those. The key needs `fitness:write`, which a key without scopes has. Send it as `Authorization: Bearer <key>` or just `Authorization: <key>`. Browser cookies don't work here.

## Import format

One JSON export in the Health Auto Export format per request:

```json
{
  "data": {
    "metrics": [
      {
        "name": "weight_body_mass",
        "units": "kg",
        "data": [{ "date": "2026-11-20 06:10:00 +1000", "qty": 80.4 }]
      }
    ],
    "workouts": [
      {
        "name": "Running",
        "start": "2026-11-21 06:00:00 +1000",
        "end": "2026-11-21 06:32:00 +1000",
        "duration": 1815,
        "distance": { "qty": 5.2, "units": "km" }
      }
    ]
  }
}
```

- Weigh-ins come from `weight_body_mass` in kg, lb or st. A date without a weigh-in gets the earliest one the request sends.
- Runs come from workouts whose name contains the word Run or Running, such as Outdoor Run. `duration` is in seconds, or the time from start to end. Distance can be km, m, mi or yd; a run without one saves as 0 km.
- Timestamps are `yyyy-MM-dd HH:mm:ss +hhmm` or ISO 8601 with an offset. Entries are dated in the account timezone. Other metrics and workouts are counted and ignored.

Send up to 4 MB and 2000 samples per request. An entry that doesn't fit this shape, such as a text `qty`, fails the request with `400` naming it, and nothing is saved. A well-formed sample with a date Fitness can't read, a future date or an out-of-range value is listed under `skipped`, and the rest still save. Device keys follow stricter rules, below.

## Matching

Fitness remembers every sample it has seen, so resending days never creates duplicates. A weigh-in matches the date's existing weigh-in. A run matches one you entered on the same date within 5% or 100 m of its distance. Fitness pairs each day's runs to match as many as it can, then by the closest distances, and a later import can re-pair a run you haven't changed since. Imported runs have the note "Apple Health". Your edits and removals in Fitness stay put on later syncs.

## Replies

With `fitness:read`, the reply lists each weigh-in date and run as `added` or `kept` with a reason, and lists future or out-of-range samples under `skipped`. A write-only key gets counts, such as `{"received": {"weights": 3, "runs": 1}}`.

| Reply                  | Meaning                                                                         | What to do                        |
| ---------------------- | ------------------------------------------------------------------------------- | --------------------------------- |
| `401 unauthorized`     | Any other authentication failure, such as a missing key                         | Send a valid API key              |
| `401 key_invalid`      | Clerk reports the key unknown, revoked or expired                               | Create a new key, or reconnect    |
| `503 auth_unavailable` | Fitness couldn't check the key with Clerk                                       | Send the same request again later |
| `503`                  | Fitness is being updated, or can't read its records contract; nothing was saved | Send the same request again later |

## Device keys

The iPhone app enrolls for a device key that can only import (`fitness:health:import`). The MCP endpoint refuses it, and it shows under Manage account → API keys as "iPhone sync: " and the device name. Each installation has one current key. Any older key fails with `401 key_invalid` and Fitness asks Clerk to revoke it.

Device requests use the same format with stricter rules:

- Every weigh-in and workout carries a `ref`: `w:<uuid>` for a weigh-in and `r:<uuid>` for a run, using the HealthKit sample's UUID.
- Only `weight_body_mass` (or `body_mass`, `weight`) and running workouts are allowed.
- Timestamps are ISO 8601 with seconds and an offset, such as `2026-11-20T06:10:00+10:00`. A run needs a duration or an end time.
- `expectedTimezone`, next to `data`, is the timezone a backfill grouped its days in. If the account uses another one, the request fails with `409 timezone_changed` and the current `accountTimezone`, and saves nothing. Regroup the days in that timezone and send them again.

A missing, malformed or repeated ref, an unsupported type or an unreadable value fails the whole request with `400 invalid_device_request`. When Fitness stores a newer records contract than the deployment that answered understands, the request fails with `426` and only the message asking to update the app, and while Fitness can't read its records contract it fails with `503 server_error`; neither saves anything. Otherwise every ref gets one outcome, in order:

```json
{
  "kind": "device",
  "accountTimezone": "Australia/Brisbane",
  "outcomes": [
    {
      "ref": "w:6f1c2a7e-3d4b-4c5a-8e9f-0a1b2c3d4e5f",
      "type": "weight",
      "result": "added",
      "code": "new"
    }
  ]
}
```

| `result`  | `code`                 | Meaning                                                   |
| --------- | ---------------------- | --------------------------------------------------------- |
| `added`   | `new`                  | Fitness saved a new entry                                 |
| `kept`    | `already_imported`     | An earlier sync imported this sample                      |
| `kept`    | `matched_existing`     | The sample matches an entry already in Fitness            |
| `kept`    | `removed_in_fitness`   | The entry this sample became was removed in Fitness       |
| `kept`    | `date_has_weighin`     | The date already has a weigh-in                           |
| `kept`    | `duplicate_in_request` | An earlier ref in this request has the same time and type |
| `skipped` | `future`               | The sample is dated after today                           |
| `skipped` | `out_of_range`         | The value is outside the app's limits                     |

Too many samples fail with `400 too_many_samples`, and a body over 4 MB with `413 payload_too_large`. Split the samples across requests.

## Enrolling a device

`POST /api/health/devices` exchanges a one-time OAuth access token for a device key. The token must name the MCP endpoint as its audience, carry `fitness:health:enroll`, come from an application in `FITNESS_DEVICE_CLIENT_IDS` and belong to an invited account.

```json
{
  "installationId": "<uuid>",
  "deviceName": "<up to 60 characters>",
  "enrollmentSequence": 1
}
```

`enrollmentSequence` is a whole number from 1 to 2^53 − 1 that counts the installation's attempts. It must rise with every attempt, retries included. The app keeps the key from the highest sequence that succeeded. The `201` reply is `{"secret", "accountTimezone", "userId", "email"}`. Connecting again replaces the installation's key. An account can hold keys on 3 installations and create 5 keys an hour.

| Reply                        | Meaning                                                         | What to do                                    |
| ---------------------------- | --------------------------------------------------------------- | --------------------------------------------- |
| `401 unauthorized`           | No valid OAuth access token for this audience                   | Sign in again                                 |
| `403 insufficient_scope`     | The token lacks `fitness:health:enroll`                         | Approve iPhone sync when signing in           |
| `403 client_not_allowed`     | The OAuth application isn't in `FITNESS_DEVICE_CLIENT_IDS`      | Use the bent Fitness application              |
| `403 not_invited`            | The account isn't on the invitation list                        | Ask the owner for an invitation               |
| `403 installation_limit`     | 200 installations of the account have tried to connect          | Ask the owner                                 |
| `400 invalid_request`        | The body is wrong                                               | Fix it; the same token can retry              |
| `409 enrollment_token_used`  | This token was already used                                     | Sign in again                                 |
| `409 stale_enrollment`       | The installation already sent this sequence or a higher one     | Retry with a higher sequence                  |
| `409 device_limit`           | 3 other installations hold keys                                 | Revoke one under API keys, then sign in again |
| `429 rate_limited`           | Too many keys or attempts; see `Retry-After`                    | Wait, then retry with the same token          |
| `503 issuance_pending`       | The account was busy and the token is unused; see `Retry-After` | Wait, then retry with the same token          |
| `503 auth_unavailable`       | Clerk or the database failed before the token was used          | Retry later with the same token               |
| `503 issuance_failed`        | Issuing failed after the token was used, or may have been used  | Sign in again                                 |
| `503 enrollment_unavailable` | Enrollment isn't enabled or configured                          | Try again later                               |

`DELETE /api/health/devices/current` disconnects the key that sends it and returns `204`. It works even with enrollment turned off. A key that is no longer its installation's current key gets `401 key_invalid`, which the app treats as disconnected. A key that isn't a device key gets `403 not_device_key`.

`GET /api/health/devices/ready` returns `200 {"enrollment": "enabled"}` when devices can connect, and `503 enrollment_unavailable` otherwise. Too many requests get `429 rate_limited` with `Retry-After` first. With `?clientId=<id>`, once enrollment is ready, it also checks that ID: an empty, malformed or repeated `clientId` gets `400 invalid_request`, and an unlisted one gets `403 client_not_allowed`.

Postgres holds the enrollment records, the rate limits and the order of attempts, so overlapping or retried enrollments never leave two keys that can import. `src/server/devices.ts` and `tests/devices.integration.test.ts` cover the details.

## Turning on enrollment

1. Apply `schema.sql`. The database user needs to read, add, change and remove rows in `fitness_device_enrollments` and `fitness_device_attempt_windows`, read, add and change rows in `fitness_device_sequences`, and `SELECT`, `INSERT` and `UPDATE` on `fitness_accounts`, since `SELECT ... FOR UPDATE` needs `UPDATE`.
2. In Clerk, create the `fitness:health:enroll` scope. Describe it on the consent screen as "Let an app on your iPhone import Apple Health weigh-ins and runs into Fitness. Imports can match or re-pair runs you've entered, and the app sees your account timezone and the results of each import."
3. Create a public PKCE OAuth application named Fitness iOS, with redirect URIs `build.bent.fitness://oauth` and `build.bent.fitness.dev://oauth`. Give it `openid`, `offline_access`, `fitness:read`, `fitness:write` and `fitness:health:enroll`. Keep `fitness:health:enroll` out of the dynamic-client and default scopes. Issue its tokens with the MCP endpoint as their audience.
4. Configure the MCP endpoint and scopes in [assistants.md](assistants.md#clerk-setup), with a valid Clerk publishable key and an `sk_test_` or `sk_live_` secret key.
5. Put the application's ID in `FITNESS_DEVICE_CLIENT_IDS` and set `FITNESS_DEVICE_ENROLLMENT=enabled`.

Readiness can take up to 30 seconds to change after a migration or configuration change.

## Apple Shortcut for weigh-ins

Shortcuts can read weigh-ins but not workouts, and only while the iPhone is unlocked. Schedule it for a time you usually use the phone.

1. Add Find Health Samples. Decline Steps when asked, choose Weight, then allow read access. Set Start Date is in the last 7 days and choose kg as the unit.
2. Add Repeat for Each over the samples. Inside it, add Format Date on the Start Date with ISO 8601 and Include ISO 8601 Time on, then a Text action containing `{"date":"<Formatted Date>","qty":<Value>}`. Value must be a plain number such as `80.4`.
3. After the loop, add Combine Text on the Repeat Results with a comma as the custom separator.
4. Add a Text action containing `{"data":{"metrics":[{"name":"weight_body_mass","units":"kg","data":[<Combined Text>]}]}}`.
5. Add Get Contents of URL with the import URL. Set Method to POST, add the headers `Authorization: Bearer <key>` and `Content-Type: application/json`, and set Request Body → File to the Text from step 4.
6. Run it once and allow it to send Health data to fitness.bent.build.
7. In Automation, add a daily Time of Day automation set to Run Immediately that runs the shortcut.
