# Administration CLI

## What Administration is

Administration is the operational view of a Cloud instance: gateway state, registered apps, routes, observability, storage diagnostics, notifications, announcements, webhooks, and metrics.

Use `cld admin` when operating a Cloud instance as an administrator. Commands inspect the selected remote Cloud instance and use the permissions of the signed-in administrator.

## Start with health and diagnostics

```bash
cld admin status --json
cld admin apps list --json
cld admin routes list --range 24h --json
cld admin diagnose --since 6h --include health,logs,telemetry,jobs,postgres,redis,metrics,sync,nats --json
```

Route hit and error counts are scoped to `--range` (1h, 6h, 24h, 7d, 30d). They used to be cumulative since the gateway router last restarted, which made a long-lived router look healthy while it was failing every request.

Use `diagnose` for a bounded troubleshooting bundle. Narrow its time window and included sections before requesting more data. Its `telemetry.failingRoutes` and `jobs` sections name the endpoints and background jobs that are actually failing, which is usually the fastest way into a problem.

## App domains

Assign a domain to an app's public site, then inspect DNS, certificate and
gateway reachability. New assignments accept known app IDs from the durable
application package registry, including stopped apps. `active` requires a live
registry entry with `public: true`.

```bash
cld --profile operator admin apps domains ls website --json
cld --profile operator admin apps domains add website example.com --yes
cld --profile operator admin apps domains add website www.example.com --redirect-to example.com --yes
cld --profile operator admin apps domains check website example.com --yes --json
cld --profile operator admin apps domains set website www.example.com --no-redirect --yes
cld --profile operator admin apps domains rm website www.example.com --yes
```

`set` takes exactly one of `--redirect-to <host>` or `--no-redirect`. Redirects
stay within the app, without chains. Remove incoming redirects before removing
their target; the error names those domains. Changes require an administrator;
OAuth mutations require `write` or `admin` scope. Domain changes and checks require `--yes`. The initial check runs in the
background. Checks run at most once per 60 seconds; later stages are `null`
after a failure. `--json` and `--jsonl` preserve the API payload. A first check
in progress can return `status: null`; list again shortly.

## Logs and storage diagnostics

```bash
cld admin logs errors --since 24h --search "timeout" --json
cld admin logs list --source gateway --level warn --since 6h --json
cld admin postgres summary --json
cld admin redis summary --json
```

`redis summary` reports memory against `maxmemory`, evicted keys with the active eviction policy, cache hit rate and connected clients alongside the keyspace counts. A rising eviction count or a falling hit rate is the signal that Redis is under pressure; key counts alone will not show it.

Use `cld admin logs show <id> --json` for the full details of a selected log entry, and `cld admin logs explain <id> --json` to get that entry together with nearby context. The `postgres` and `redis` command groups also provide tables, schemas, extensions, and sampled prefix views; read their command help before narrowing a diagnostic.

`postgres summary` includes deadlocks since statistics reset and the ages of the oldest transaction and active query. `postgres tables` includes sequential and index scan counts since reset. These counters describe activity; a sequential scan alone does not prove that an index is missing.

## Request telemetry

Start with `telemetry routes`, not with individual events. Routes are real route templates such as `/api/mail/mailboxes/:id`, so a failing endpoint is identifiable; an aggregate request count is usually dominated by one busy route and says very little.

```bash
cld admin telemetry routes --sort errorRate --range 24h --json
cld admin telemetry routes --sort requests --range 7d --json
cld admin telemetry overview --range 24h --app mail --json
cld admin telemetry explain "/api/mail/mailboxes/:id" --json
```

Ranges are `1h`, `6h`, `24h`, `7d`, and `30d`. Sort by `errorRate` to find what is broken and by `requests` to find what is popular; `errors`, `slow`, and `duration` are also available. `errorRate` ignores routes below 20 requests so a single failure cannot top the list. Narrow to failing routes with `--errors`, to slow ones with `--slow`.

`telemetry overview` counts server errors (5xx), client errors (4xx), and rate limits (429) separately — a rate-limited caller and a broken endpoint need different responses. `telemetry explain <route>` bundles one route's error breakdown, recent requests, and related error logs. `telemetry timeseries` places when a change started.

The older `telemetry summary`, `telemetry events`, and `telemetry apps` remain for raw event access.

## Background jobs

```bash
cld admin jobs list --json
cld admin jobs list --health stuck --json
cld admin jobs list --health failed --window 7d --json
cld admin jobs list --type backfill --window 7d --json
cld admin jobs runs --source gateway:telemetry:cleanup --json
cld admin jobs show <traceId>:<spanId> --json
```

Run statistics are scoped to `--window` (10m, 1h, 12h, 24h, 7d, 30d) and exclude schedule-definition spans, which are registration records rather than runs.

Three states are deliberately distinct:

- **running** — open and started recently, genuinely in flight.
- **stuck** — open past the abandonment threshold. Nothing is working on these; a process died mid-run and left the span open. Stuck is counted across all retained spans rather than within the window, because an abandonment is old by definition and a windowed count would hide it.
- **anomalous** — finished, but took longer than that threshold. These come from sweeps closing orphaned spans long after the fact and are excluded from the duration percentiles so those describe real runs.

`--health failed` means the most recent run of a source failed, i.e. it is unhealthy right now — it does not list every source that has ever failed. `--health stuck` lists sources with abandoned spans. Fast successful runs are counted by minute in Gateway Ops rather than stored individually. Slow successes and recovered retries also enter those counters; do not add counts to trace totals. Use `jobs runs --source <id>` for diagnostic run history and `jobs show` for a single run with its recorded events, which is the closest thing a background job has to a log. These commands are read-only; trigger a schedule from the admin UI.

Backfills process existing records. Sync pump runs appear under `--type backfill`;
their source is the pump ID. Inspect the returned source with `jobs runs` and
the returned run ID with `jobs show`. A completed pump does not prove that all
dispatched jobs succeeded; inspect those job sources separately.

## Workflows

```bash
cld admin workflows health --json
cld admin workflows runs --state failed --json
cld admin workflows runs --state needs_attention --window 7d --json
cld admin workflows show <run-id> --json
cld admin workflows effects --json
cld admin workflows events --json
cld admin workflows cancel <run-id> --yes
cld admin workflows resolve <run-id> <step-key> --decision failed --message "provider rejected it" --yes
```

Every app's workflow runs live in one schema, so these read across all of them; `--app` narrows `runs`, `effects`, and `events` to one. Start with `workflows health`, which is one row per app and takes only `--window`. Windows here are `1h`, `24h`, `7d`, and `30d` — a narrower set than the background-job windows above.

Four columns there are the ones worth acting on:

- **stranded** — effects that left the process and never reported back. A replay refuses to repeat them, because repeating is how the same message goes out twice, so each is a run that cannot continue until a human decides. `workflows effects` lists them.
- **undispatched** — events that never turned into runs, either matching no activation or failing to dispatch. This is what a workflow that silently stopped firing looks like: the occurrence happened, nothing ran, and nothing errored anywhere visible. `workflows events` lists them with `attempts` and the last error.
- **attention** — runs that need a decision rather than a retry.
- **worst lag** — the gap between the occurrence that caused a run and the run actually starting. A growing lag means the workers are behind, not that anything failed.

`workflows runs` hides the child runs of a fan-out unless `--children` is passed; use `--parent <run-id>` to list one fan-out's direct children. A bulk operation over ten thousand records would otherwise bury everything else. `workflows show` gives one run with its steps, the event that caused it, and its effect budget as `used/limit`. `runs`, `effects`, and `events` page with `--page` and `--limit`.

Two deliberate mutations mirror the admin UI. Both require `--yes`: `workflows cancel` requests cooperative cancellation without undoing completed effects, while `workflows resolve` records external evidence for a stranded effect without repeating it.

Mind the vocabulary in these outputs. A **run** is `queued`, `running`, `waiting`, `succeeded`, `failed`, `canceled`, or `needs_attention`, and `--state` accepts exactly those. A **step** in `workflows show` has its own set — `running`, `completed`, `waiting`, `failed`, `needs_attention`, `terminal`, `planned`, `unsupported`, `indeterminate`, `canceled` — so a finished step reads `completed`, never `succeeded`. The `Effect` column beside it is the effect journal's state, not the step's.

The same runs are visible in the browser at `/admin/observability/workflows`. Apps do not keep their own run tables, so there is no per-app equivalent of these commands.

## Notifications and announcements

```bash
cld admin notifications list --status error --json
cld admin notifications summary --json
cld admin announcements list --json
cld admin announcements create --title "Maintenance" --body-file ./maintenance.md --tone warning
```

Notification batches are drafts until explicitly finalized. Create them with a Markdown body and an audience-selection JSON file, inspect the resulting draft, then finalize only after the intended recipients are confirmed:

```bash
cld admin notification-batches create --subject "Maintenance" --body-file ./maintenance.md --selection-file ./audience.json
cld admin notification-batches get <batch-id> --json
cld admin notification-batches finalize <batch-id> --yes
```

`cld admin notification-batches recipients <batch-id>` shows `mailId` and
`mailStatus` alongside recipient status and attempts. JSON output includes
`outgoingMailId` and `outgoingMailStatus`; the status becomes null after mail
record retention. Recipients stay `sending` while outgoing mail is in flight.

Use the exact command help to prepare the audience-selection JSON and to retry failed recipients. Deleting a draft cannot be undone.

## Legal documents

Terms, Privacy, and Imprint can use local Markdown or redirect to an external
URL. Inspect the effective source before changing it:

```bash
cld admin legal list
cld admin legal get terms --json
cld admin legal set terms --content-file ./terms.md
cld admin legal set privacy --url https://example.org/privacy
cld admin legal reset imprint --yes
```

`set` accepts exactly one content source or URL. Local Markdown can be passed
directly, from a file, or through standard input. `reset` clears the complete
document configuration and requires confirmation.

## Account categories

`admin accounts config get --json` returns the complete policy for `guest`,
`login`, and `freeipa`. Each has independent `enabled` and `visible` booleans;
`login` also has a configurable `label` (default `Login`). Save the complete
object with `admin accounts config set --config-file ./accounts.json --yes`,
or use exactly one of `--config` and `--stdin` instead.

Hiding a category only removes it from the general login selector; allowed
accounts can still use direct login links. Disabling also blocks subsequent
user-bound authentication, including existing sessions and delegated credentials.
Data and credentials are retained. Disabling your own category can prevent your
next CLI request. Emergency recovery requires a valid admin token and explicit
confirmation to re-enable all local Login accounts; visibility is preserved.

## Linux identities

```bash
cld admin linux config get --json > ./linux.json
cld admin linux preview --json
```

Edit the exported configuration's `enabled`, `rangeStart`, `rangeEnd`,
`homeTemplate` and `loginShell` fields. Reserve the numeric range across all
connected systems before enabling identity assignment. Apply the complete file with:

```bash
cld admin linux config set --config-file ./linux.json --range-reserved --yes
```

Use exactly one of `--config`, `--config-file` or `--stdin`. Enabled
configuration always requires `--range-reserved`; disabling with `enabled:false`
requires only `--yes` and retains existing identities. The server checks current
FreeIPA ranges and known identities before accepting the configuration.

While enabled, new local full accounts and local guests promoted to full accounts
receive Linux attributes automatically. Failure rolls back the account change.
Existing accounts require an explicit backfill; enabling does not modify them.
Guests and FreeIPA-managed accounts do not receive local identities.

Preview is read-only and returns up to 50 accounts plus `nextCursor`. Continue
with the same `--search <username>` and `--scope ready|all` filters when used;
the default scope is `all`. Filtering happens before pagination. Continue
with `preview --after <nextCursor> --json` until the cursor is null. Individual
preparation and home/shell changes live under `cld accounts users linux`;
`cld accounts groups make-posix` also supports local groups. No command here
enables computer login, sudo or shared storage.

## Webhooks and metrics

```bash
cld admin webhooks list --json
cld admin webhooks create --name "Ops alert" --url https://example.org/webhook --min-status error
cld admin metrics status --json
cld admin metrics catalogue --category postgres --json
cld admin metrics read
```

Webhook changes affect health notifications. Test a webhook with `cld admin webhooks test --help` before relying on it. A monitoring system reads the metrics with a service account: `cld service-accounts add gateway-ops.metrics cloud --name "Prometheus" --out ./metrics.key` creates one with its API key, and `cld service-accounts ls gateway-ops.metrics cloud` lists them.

## Applications with a problem

`cld admin apps list` and `cld admin apps get <app-id>` print below their table what is wrong with an application, for example that it was built for another major version of Cloud and needs a version that was built with this release. With `--json`, the same sentences are in the field `signals`.

## Maintenance mode

```bash
cld admin maintenance on --message "Wir spielen Version 2.4 ein." --until 14:30
cld admin maintenance status --json
cld admin maintenance until 15:00
cld admin maintenance on --quiesce
cld admin maintenance on --no-quiesce
cld admin maintenance bypass
cld admin maintenance off
```

While maintenance is on, the gateway shows a maintenance page and answers every other request with `503` problem JSON (code `maintenance`). These commands still reach Core. `bypass` prints a personal link and its latest expiry: the browser that opens it sees the Cloud address as usual (sign-in still required) until the maintenance ends, for at most 12 hours. Only `off` ends a link early, and it ends all of them. Treat the link like a password; outside maintenance the command prints one sentence and exits with code `1`. Maintenance never ends by itself. Any other `cld` command prints one sentence and exits with code `75` while maintenance is on, so scripts can wait and retry. `--quiesce` adds stage „Ruhe“: every app stops taking background work and drains it; `status` then reports `quiet: { quiet, total, busy }`. Wait until `quiet` equals `total` before work that needs a still Cloud. `--no-quiesce` or `off` resumes the work; missed schedule ticks run once. Details: [Maintenance mode](/en/docs/operations/maintenance-mode).

## Complete command catalogue

Run `cld admin <command> --help` for flags, filters, pagination, and confirmation requirements.

| Area | Commands |
| --- | --- |
| Instance | `status`, `diagnose` |
| App registry | `apps list`, `apps get`, `apps status`, `apps remove` |
| App domains | `apps domains ls`, `apps domains add`, `apps domains set`, `apps domains check`, `apps domains rm` |
| App keys | `apps keys list`, `apps keys create`, `apps keys revoke`, `apps migration status`, `apps migration observe` |
| Routes | `routes list` (windowed via `--range`) |
| Maintenance mode | `maintenance on`, `maintenance until`, `maintenance off`, `maintenance status`, `maintenance bypass` |
| Logs | `logs list`, `logs summary`, `logs stats`, `logs errors`, `logs problems`, `logs show`, `logs explain`, `logs tail`, `logs sources`, `logs cleanup`, `logs retention show`, `logs retention set` |
| Telemetry | `telemetry routes`, `telemetry overview`, `telemetry timeseries`, `telemetry explain`, `telemetry summary`, `telemetry events`, `telemetry apps`, `telemetry browser` |
| Background jobs | `jobs list`, `jobs stats`, `jobs runs`, `jobs show` |
| Workflows | `workflows health`, `workflows runs`, `workflows show`, `workflows cancel`, `workflows effects`, `workflows resolve`, `workflows events` |
| Postgres diagnostics | `postgres summary`, `postgres tables`, `postgres schemas`, `postgres extensions`, `postgres indexes`, `postgres sessions` |
| Redis diagnostics | `redis summary`, `redis prefixes` |
| Notifications | `notifications list`, `notifications summary`, `notifications get`, `notifications resend`, `notifications pending-system`, `notifications send-pending-system` |
| Notification batches | `notification-batches list`, `notification-batches preview`, `notification-batches create`, `notification-batches get`, `notification-batches finalize`, `notification-batches recipients`, `notification-batches retry-failed`, `notification-batches retry-recipient`, `notification-batches delete-draft` |
| Announcements | `announcements list`, `announcements create`, `announcements update`, `announcements delete` |
| Legal documents | `legal list`, `legal get`, `legal set`, `legal reset` |
| Linux identities | `linux preview`, `linux config get`, `linux config set` |
| Account categories | `accounts config get`, `accounts config set` |
| Account administration | `accounts administration get`, `accounts administration set`, `accounts sources list` |
| Webhooks | `webhooks list`, `webhooks get`, `webhooks apply`, `webhooks create`, `webhooks update`, `webhooks test`, `webhooks delete` |
| Metrics | `metrics status`, `metrics read`, `metrics catalogue` |
| Service accounts | `service-accounts list`, `service-accounts show`, `service-accounts create`, `service-accounts enable`, `service-accounts disable`, `service-accounts rotate-secret`, `service-accounts keys list`, `service-accounts keys create`, `service-accounts keys revoke`, `service-accounts avatar show`, `service-accounts avatar random`, `service-accounts avatar set`, `service-accounts avatar photo`, `service-accounts avatar use`, `service-accounts avatar delete-photo` |

## AI usage and feedback

Use `cld admin ai usage report --json` for the complete filtered report.
List commands are `users`, `models`, `tasks`, `apps`, `launches`, `capabilities`,
`feedback`, and `runs`. Discover identifiers with
`cld admin ai usage facets --field userId --search <name> --json`.

Shared filters: `--range 24h|7d|30d|90d`, `--user <uuid|unassigned>`,
`--model <profile-id>`, `--provider-model <model>`, and `--app <app-id>`.
Use `--sort negativeRate` or `--sort negative` for user/model comparisons.
Use `--direction asc|desc` to choose the comparison sort direction (default: `desc`).
Feedback accepts `--rating up|down` and `--reason`; runs accept
`--kind chat|background|tool`, `--status`, `--task`, `--error-code`, and `--search`.
These local filters affect only their list, preserving report denominators.

List JSON includes `items`, `total`, `page`, `perPage`, and the resolved query.
Use `--page` and `--per-page` (1–100) and preserve `--until` from the first
response when collecting pages. `--jsonl` emits one full item per line from
that page. `cld admin ai usage get <kind> <uuid> --json` reads a single run,
including its full stored error. No command exposes private chat message text.


## Sync and NATS

`admin sync` inspects application-owned work; `admin nats` reads broker diagnostics.
Both use the current administrator role. OAuth reads accept `read` or `admin`; recovery actions still require `admin` scope (see the step-up instructions below).

```bash
cld admin sync status --json
cld admin sync resources list --app mail --problems --json
cld admin sync dead-letters list <app> <queue|job|topic> <store> --limit 20 --json
cld admin sync dead-letters get <app> <queue|job|topic> <store> <message> --sequence <streamSequence> --json
cld admin sync schedules list --app mail --json
cld admin nats status --json
cld admin nats streams list --app mail --namespace dev --problems --limit 20 --json
cld admin nats consumers list <stream> --json
cld admin diagnose --include sync,nats --json
```

Follow `nextCursor` using `--cursor` for Sync stores, or `nextOffset` using
`--offset` for NATS lists. Store pages show oldest retained failures first.
Queue/job details need the list entry's `streamSequence`; topic details do not.
JSON retains completeness and page metadata. JSONL lists start with a typed
`snapshot` record, followed by typed entries. A partial scan is not proof that
unlisted resources are healthy. `diagnose` excludes payload previews.

After inspecting a failure, queue/job `sync dead-letters requeue`, topic
`sync dead-letters replay` (with `--consumer` and `--tenant`), and
`sync dead-letters delete` require `--yes`. Deletion is permanent.
`sync schedules run <app> <scheduler> <schedule> --request-id <stable-id> --yes`
accepts work; reuse the request ID after an uncertain response. Inspect the
returned run with `sync schedules runs get <app> <scheduler> <schedule> <run-id>`;
`--timeout-ms` permits a bounded wait, and `completed: false` means pending.

## App credentials

Use the generic workload administration commands for any owning app:

```bash
cld admin app-credentials apps
cld admin app-credentials list mail --json
(umask 077; cld admin app-credentials create mail --name production --yes > mail-credential.txt)
cld admin app-credentials revoke mail <credential-id> --yes
cld admin app-credentials enable mail --yes
cld admin app-credentials disable mail --yes
```

Creation prints the token once; structured output includes token and metadata.
Transfer the token to the deployment secret store, then remove the temporary
file. An optional `--expires-at` takes a future ISO 8601 timestamp. Lists show
metadata only. Core issues and rotates `Runtime <instance>` credentials automatically.
Revoking an automatic runtime credential disables the app's workload account
across all instances and restarts. `enable <app> --yes` allows issuance again;
`disable <app> --yes` blocks workload access explicitly. The equivalent API is
`PATCH /api/admin/identity/workloads/<app>` with `{"status":"active"}` or
`{"status":"disabled"}`. Revoked tokens stay revoked after re-enabling. For an explicit
host-run override, configure `CLOUD_APP_CREDENTIAL` only in its owning app and
`CLOUD_CORE_INTERNAL_ORIGIN` with Core's private origin. Mandates still control
the allowed background actions. For rotation, create and deploy a replacement,
verify its calls, then revoke the old credential. The equivalent UI is
**Administration → Apps**, then the app and **Keys → Tokens for host operation**.


## Service accounts

A program signs in to Cloud with a service account. The account belongs to a person, to an object of an app
(such as a Space), or to the organization. You create accounts of the organization here. Such an account
appears with its robot picture in pickers, activity, and audit. It starts with no access, and you grant it
access like a person (Space membership, Notebook access, and so on).

```bash
cld admin service-accounts create "Release bot" --profile release-bot --yes
cld admin service-accounts list --json
cld admin service-accounts show "Release bot"
cld admin service-accounts disable "Release bot" --yes
cld admin service-accounts enable "Release bot" --yes
cld admin service-accounts rotate-secret "Release bot" --profile release-bot --yes
```

`list` shows the accounts of the organization; `--status` and `--search` narrow it. A command for one
account takes its ID, or the exact name of an account of the organization. The name must match one account.

`create` creates the account and a confidential OAuth client with the scopes
`openid profile email offline_access read write admin`, so the account acts as far as its grants reach; `admin`
gives no administrator role. It then writes the client ID and secret into the local `cld` profile named by
`--profile`. The secret is never printed, also not with `--json`; add `--fd0` to keep it in fd0 instead of the
config file, and `--server` when the profile should target another origin than the administrator's. If the client
or the profile cannot be created, the new account is disabled again. Afterwards the program runs
`cld --profile release-bot …`, and `cld` obtains and renews its access tokens itself. `rotate-secret` regenerates
the client secret and updates the local profile.

### Disable and enable

`disable` stops every key, secret, and token of the account at once. `enable` lets them work again, except a
revoked or expired key. Both commands also take the ID of an account of a person or an object. Two sorts of
accounts are stopped elsewhere, and the command says where: the own account of an app under
**Administration → Apps**, and an account of Code under **Administration → Code**.

The changeover to one account for each API key left some accounts that wait for their app. You cannot enable such an
account by hand. It works again once the app has taken it over. If you disable a waiting account, it stays disabled
then, too. If you enable it before, it waits again. The account list of Accounts finds these
accounts with the status "Waiting for its app", and `GET /api/accounts/accounts` with `status=waiting`.

### API keys

```bash
cld admin service-accounts keys list --json
cld admin service-accounts keys list "Release bot"
cld admin service-accounts keys list --owner person --user ada.lovelace
cld admin service-accounts keys create "Release bot" --name automation
cld admin service-accounts keys revoke "Release bot" <key-id> --yes
```

`keys list` shows the keys of all accounts, or of the account you name. Each row has the account and its owner: the
person, the type and ID of the object, or the organization. Filter with `--owner` (`person`, `object`, `organization`),
`--user`, `--status`, and `--search`.

`keys create` issues a key for an account of the organization and prints it once; `--expires` sets an ISO 8601 end.
A key has no scopes: it can do what the grants of its account allow. `keys revoke` ends only a key of the named
account. Confirm the key ID and its owner first, because a revoked key never works again.

The list also has the tokens with which apps sign in, but not their app keys (`cld admin apps keys list`). Manage
these tokens with `cld admin app-credentials`: if you revoke the automatic token of an app, its account is disabled
for all instances.

### Picture

Every account of the organization gets a robot picture drawn from its ID, so it never shows a bare icon. Change the
robot parts or use a photo:

```bash
cld admin service-accounts avatar show "Release bot" --json
cld admin service-accounts avatar set "Release bot" head=round color=teal antenna=dish
cld admin service-accounts avatar random "Release bot"
cld admin service-accounts avatar photo "Release bot" ./logo.png
cld admin service-accounts avatar use "Release bot" robot
cld admin service-accounts avatar delete-photo "Release bot" --yes
```

An unknown part or value lists the choices. A photo is a square PNG, JPEG, or
WebP of at most 48 KiB; deleting it shows the robot again.

## Built-in Assistant Skills

Use `cld admin ai skills list --json` for exact Skill IDs, revisions, template
origin and status, and `cld admin ai skills templates --json` for the current
trusted template IDs and versions. These commands require platform-admin access.

For an existing installation, `ai skills associate <skill-id> --template <id>
--template-version <version> --revision <revision> --yes` explicitly links a Skill
and preserves its content. Never infer authorization from a matching name.
`ai skills reset` takes the same flags and replaces all content and references.
Export customized content in Assistant settings first when a copy is needed.
Read again after a revision or template conflict; do not retry with guessed values.

Unmodified linked Skills receive newer templates automatically. Customized Skills
stay intact. Identity, grants, personal activation, and loaded turn snapshots are
preserved. Deleted linked Skills stay deleted; there is no automatic recreation,
merge, or version history.

## Models, variants and request settings

Configure provider connections, models and class assignments with
`admin ai providers`, `admin ai models`, `admin ai variants` and `admin ai classes`.
See [Models and providers](/en/docs/ai/models-and-providers) for creation,
access, deletion and class fallback.

Read a model with its variants, then update shared model parameters or a
variant's thinking level and overrides:

```bash
cld admin ai models list --json
cld admin ai models show MODEL_ID --json
cld admin ai models update MODEL_ID --input-file model-patch.json --yes --json
cld admin ai variants update MODEL_ID:deep --input-file variant-patch.json --yes --json
```

For example, `model-patch.json` can contain `{"extraBody":{"custom":true}}`.
`variant-patch.json` can contain `{"reasoningEffort":"low","extraBody":null}`.
Use the model ID alone to update its standard variant. Only supplied fields
change; JSON `null` clears an optional value. Updates also accept
`--input <json>` or `--stdin`. Each command reads the current row revision before
saving; read again and reconcile on conflict.

Endpoint headers belong to the provider connection. Configure them in
administration or through `PUT /api/admin/core/ai/providers/{id}/headers` with
`{"revision":CURRENT_REVISION,"headers":{"X-Endpoint-Token":"value","X-Old":null}}`.
Read its revision with `cld admin ai providers show PROVIDER_ID --json`.
Header values are write-only; reads expose `requestHeaderNames`. Use protected
input for header values. Extra headers require vLLM or OpenAI-compatible
providers. See [Models and providers](/en/docs/ai/models-and-providers) for
connection and request settings.

## AI prices, Assistant cost budgets, and background stop

Use `cld admin ai quotas` for the same controls as **Admin → AI → Assistant limits**.
All commands require a platform administrator. These limits apply only to direct
Assistant reference costs calculated from model input/output prices. They exclude workflows, background AI,
and separate image or audio model calls. Enforcement is off by default.

```bash
cld admin ai quotas config get --json > quotas.json
cld admin ai quotas models --json
cld admin ai quotas users --search "Alex" --page 1 --json
cld admin ai quotas report --range 7d --sort cost --status exhausted --json
cld admin ai quotas balance --type user --id <user-uuid> --json
```

`report` returns period costs, charts, and current per-model balances from the
same report as the GUI. Filters: `--range` (`24h`, `7d`, `30d`, `90d`), `--search`,
`--model`, `--status` (`all`, `available`, `exhausted`, `unknown`, `unlimited`,
`disabled`), `--sort` (`label`, `cost`, `lastUsed`), `--direction` (`asc`, `desc`),
`--page`, and optional `--identity` plus `--identity-type` (`user`,
`service_account`). Reuse the returned `query.until` with `--until` for subsequent
pages. Unlike `users`, this report includes costs and effective allowances.

Without a search, `users` lists identities with direct chat activity, including
service accounts. `--search` also finds identities that have not used chat yet.
Follow `page`, `perPage`, and `total` to read further pages. Use `--type service_account`
for a service account's balance or reset. Resolve grant identities using
`cld accounts users list`, `cld accounts groups list`, or
`cld admin service-accounts list`; inspect their help for search options.

Edit the exported `quotas.json`, preserving its `revision`, then save it:

```bash
cld admin ai quotas config set --config-file quotas.json --yes --json
# Alternatively, provide the same complete document through stdin:
cat quotas.json | cld admin ai quotas config set --stdin --yes --json
```

This replaces the entire configuration, including `enabled` and all rules.
To disable enforcement, set `enabled` to `false` and keep the rules. To remove a
rule or grant, omit it from the edited document. A stale revision fails with a
conflict: fetch again, reconcile the edits, and deliberately resubmit. Do not
retry a write by silently replacing its revision.

Each rule has this shape (the exported configuration wraps rules in
`{"enabled":false,"revision":0,"rules":[]}`; use the actual revision):

```json
{
  "scope": "*",
  "hours": 24,
  "anchor": "2026-09-14T00:00:00Z",
  "grants": [
    { "principal": { "type": "authenticated" }, "limit": 10 },
    {
      "principal": { "type": "group", "groupId": "00000000-0000-4000-8000-000000000001" },
      "limit": null
    }
  ]
}
```

Replace sample UUIDs with real IDs. `scope` is a model profile ID from `models`,
or `*` for all direct chat models. `hours` is an integer from 1 to 8760;
`anchor` is a UTC ISO timestamp defining fixed reset windows. Changing `hours`
alone keeps that anchor and recalculates the periods from it. To begin a new
period when changing the interval, also set `anchor` to the intended start time
(the GUI uses the current time for this change). One rule per scope
is allowed. Each grant has a nonnegative cost `limit` (up to six decimal places), or `null` for
unlimited. Supported principals are `authenticated`, `user` with `userId`,
`group` with `groupId`, and `service_account` with `serviceAccountId`.
An optional `displayName` labels the grant; it does not determine identity.
Public grants are not supported.

Matching grants use the maximum allowance, not the sum. An unlimited wildcard
grant overrides all model limits. Finite wildcard and model limits both apply;
a model-specific unlimited grant does not remove a finite wildcard limit.
A configured scope with no matching grant has a zero allowance. An absent scope
imposes no limit. Quotas do not grant model
access, and saving configuration does not reset recorded usage.

To reset one identity and scope, create a UUID for that operation and retain it:

```bash
cld admin ai quotas reset --type user --id <user-uuid> --scope '*' \
  --request-id <reset-operation-uuid> --yes --json
```

Reuse that request ID after a timeout or uncertain response. A later, distinct
reset needs a new UUID. Quote `*` to prevent shell expansion. Resetting one scope
does not reset the other scopes or delete usage history. The response contains
the updated balance. Reads and writes also support `--jsonl`; list responses
retain their response envelope and pagination fields.

Interrupted-call token amounts can be estimates; balances expose the number of
`estimated` calls separately from `unknown`. Estimates count toward limits.
The `authenticated` principal matches people, including guests and their delegated credentials. Service accounts need their own grant or a group. Raw call history
is retained for 8,760 hours (the maximum quota window), with bounded cleanup;
usage history in balances is not a lifetime total. Reset IDs remain durable.


Set reference prices before creating model-specific budgets:

```bash
cld admin ai models list --json
cld admin ai models update MODEL_ID --input-file model-patch.json --yes --json
cld admin ai variants update MODEL_ID:deep --input-file variant-patch.json --yes --json
```

A price patch is `{"pricing":{"inputPerMillion":0.5,"outputPerMillion":2}}`;
`{"pricing":null}` removes model pricing or a variant's price override. Both
prices are required, nonnegative, with up to six decimal places and a maximum
of 1,000,000. A variant inherits model prices unless overridden. Zero is
explicitly free. Unpriced or free calls bypass cost budgets and the background
stop. Audio pricing is not supported. Updates use the current model or variant
revision and leave omitted fields unchanged. Read again and reconcile on conflict.

Configuration additionally includes `unit` (default `EUR`, maximum 16 characters)
and optional `background: {"enabled":true,"warnAt":5,"stopAt":10}`. All model
prices, budgets and reports use the same unit; fictional units are allowed.
Changing the unit after priced usage is rejected. `warnAt` can be `null` or a
nonnegative amount below positive `stopAt`. Both accept six decimal places.
The background stop is off by default and independent of chat enforcement.

```bash
cld admin ai quotas background status --json
cld admin ai quotas background release --yes --json
```

This is a global rolling 24-hour stop for priced background tasks and workflows.
Warnings/stops notify platform administrators through Cloud notifications.
Existing calls can finish. Once triggered, the stop latches until explicit
release; it does not reset the next day. Release requires usage below the saved
threshold and no unknown priced costs in the window, or disabled enforcement.
Releasing a latched stop advances the configuration revision: run
`cld admin ai quotas config get --json` again before the next configuration write.
Pending reservations alone do not latch the stop. Calls wait for capacity for up
to two minutes, then follow the caller's retry policy if still blocked.
Raise the threshold or disable it through `config set` before releasing when
needed. The operator separately chooses which failed workflows to retry.

Investigate costs without changing configuration:

```bash
cld admin ai usage report --range 7d --json
cld admin ai usage workflows --range 30d --sort cost --json
cld admin ai usage runs --workflow WORKFLOW_UUID --workflow-run RUN_UUID --json
cld admin ai usage models --sort cost --json
cld admin ai usage tasks --sort cost --json
```

Usage is one row per actual provider attempt, including repair/retry; copies and
replays add no cost. Section JSON includes the unit and paginated items. Unknown
costs are `null`, explicit free costs are zero, and coverage explains incomplete
totals. Costs use price snapshots and reported tokens, not provider invoices.
Cached-token discounts and separately billed modalities are not reconstructed.
Raw tokens remain available for diagnosis. Historical data survives chat deletion.
This alpha cut does not migrate old token quotas or credits; configure prices
and cost limits explicitly, with unlimited usage as the default.

## Outgoing mail

```bash
cld admin outgoing-mail profiles list --json
cld admin outgoing-mail profiles get noreply --json
cld admin outgoing-mail profiles put noreply --config-file sender.json
cld admin outgoing-mail profiles test noreply --to operator@example.org
cld admin outgoing-mail profiles set-default noreply --yes
cld admin outgoing-mail profiles delete old-sender --yes
cld admin outgoing-mail apps list --json
cld admin outgoing-mail apps set inventory --default --yes
cld admin outgoing-mail apps set inventory --profiles noreply,alerts --yes
cld admin outgoing-mail apps set inventory --none --yes
cld admin outgoing-mail log list --app inventory --status queued,failed --limit 20 --json
cld admin outgoing-mail log show <id> --json
cld admin outgoing-mail log show <id> --content --json
cld admin outgoing-mail log cancel <id> --yes
cld admin outgoing-mail log cancel --batch <batchId> --yes
cld admin outgoing-mail retention show --json
cld admin outgoing-mail retention set --content-days 90 --record-days 365 --yes
```

SMTP and IMAP passwords belong only in `--config-file` or `--stdin`, never inline
`--config`. Replacements include the current revision; an omitted password is
kept, and null clears it. Default access follows the current default profile;
`--none` stores an empty selected set. Every app must declare `mail:send`.
If a password is stored, changing the SMTP host requires supplying the password
again or clearing it with null. Core's notification, sign-in, and password-reset
emails always use the default profile; Core's access cannot be changed.

To collect bounces, include this optional block in the complete configuration
passed to `profiles put`:

```json
{
  "imap": {
    "host": "imap.example.org",
    "port": 993,
    "secure": true,
    "user": "noreply@example.org",
    "password": "replace-with-your-password",
    "folder": "INBOX"
  }
}
```

Supply `folder` explicitly; use `"INBOX"` for the inbox. User and folder are
trimmed; whitespace-only values are rejected. `secure: true` uses implicit TLS;
`false` requires STARTTLS before authentication. DNS names and IP hosts are
supported; the server certificate must cover the configured host.
IMAP password omission keeps it, `null` clears it, and a host change requires re-entry or clearing.
Inline `--config` rejects `imap.password`, including `null`. Setting `imap` to
`null` or omitting it on replacement disables collection and clears its cursor.
`profiles list` and `profiles get` show the host/folder and bounce status: the
last check time, last error, `pending`, or `off`. JSON returns
`imap.hasPassword` and `bounces: { checkedAt, error }`, never credentials.
Core polls read-only every five minutes. A read failure is retried once on a
new connection, then that UID is skipped and logged with the profile key and
UID. Interrupted or failed checks retain completed progress. Servers without
ESEARCH use bounded UID windows and checkpoint empty ranges. Database failures
stop the check.

Only standard delivery reports matching the stored Message-ID mark sent mail
`bounced`; later sender-domain changes do not affect matching. Final-Recipient,
or otherwise Original-Recipient, must match a message recipient
case-insensitively; stored failures retain the message's recipient spelling.

`bounces.error` is a code or null. For `open_failed`, check credentials, folder,
TLS, required STARTTLS, egress, and mailbox UIDVALIDITY. For `target_blocked`, allow
the IMAP host, address or range with `OUTGOING_MAIL_ALLOWED_TARGETS`, then restart
Core. For `search_failed`, check IMAP availability and UID search support. For `apply_failed` or
`save_failed`, check database availability. `interrupted` means shutdown or the
processing budget expired; the next tick resumes from saved progress. A
successful check clears the error. See
[Outgoing mail operations](/en/docs/operations/outgoing-mail) for collection
limits and network requirements.

Outgoing mail log reads require an administrator. `log list` supports `--app`,
`--profile`, `--status` (comma-separated), `--since` (ISO), `--ref scope[:id]`,
`--recipient` (substring), `--cursor`, and `--limit` (1–100). Use `nextCursor`
to continue. List and show return metadata only. `show --content` reads bodies
and headers through an audited endpoint, or reports purged content. Cancel
needs `--yes` and exactly one message ID or `--batch <batchId>`. A message ID
accepts only queued records; other states return 409, `message_not_queued`.
A batch cancels all queued members and returns `{ batchId, cancelled }`, leaving
sent and sending members alone. Unknown batches return `batch_unknown` (404).
Record retention deletes idempotency keys with their rows.

`retention show` returns the effective `{ contentDays, recordDays }` settings.
`retention set` requires both day flags and `--yes`. Values must be whole days
from 1 to 36500, with record retention at least as long as content retention.
The API saves both settings in one transaction and audits their old and new
values as `outgoing_mail.retention.update`.

## Sign-in locations

Inspect or replace the City and ASN databases used for approximate sign-in
locations. These commands use the same API as **Admin → Sign-in & security → Sign-in →
Sign-in locations** and require an administrator:

```bash
cld admin geoip status --json
cld admin geoip upload ./database.mmdb.gz
cld admin geoip reset city --yes
```

Uploads accept IPv6 City or ASN `.mmdb` and `.mmdb.gz` files. The CLI compresses
raw files while streaming them. Limits are 192 MiB unpacked and 128 MiB per
request. Follow the provider's licence and keep the data current; the status
marks data older than about six months. Postgres stores one upload per type,
which stays active until reset. Other Core instances pick up changes within
about a minute of lookups. `reset asn --yes` resets ASN; `reset --yes` resets
both types. Status includes DB-IP attribution while DB-IP data is active.

## Environment-backed settings

Run `cld admin settings status --env --json` after an upgrade. Exit 0 means no
reported process needs attention; nonzero means a conflict, invalid env value,
unreadable row, pending import, or unavailable process. Values are never
printed. Resolve the problem before removing deprecated environment entries.
Use `cld admin settings list [--app <id>] --json` to discover keys and types, then `settings show <key>` for presence and readability. Neither prints values. Omit `--app` for the platform catalog, including `logs.trace_retention_days` and `logs.retention_days`; `--app core` restricts the result to Core settings. Use `--app <id>` for application-owned settings.
Use `cld admin settings set <key> --value '<JSON>' --yes`, adding `--app <id>`
for application-owned keys. Secret settings require `--from <private-json-file>` or `--from -` for stdin; they cannot be supplied with `--value`. Use `--replace-unreadable` only for an explicit
whole replacement.
## Application Ed25519 keys

```bash
cld --profile operator admin apps keys create inventory --out-dir ./secrets
cld --profile operator admin apps keys create oauth --grant oauth:issue --out-dir ./secrets
cld --profile operator admin apps keys create --all --apps ./apps.txt --out-dir ./secrets --format k8s-secret
cld --profile operator admin apps keys list inventory --json
cld --profile operator admin apps keys revoke inventory <keyId> --yes
```

Creation generates keys locally. `--out-dir` is required; files and provisional
enrollment state have mode 0600. Formats are `file` (default), `env`, `compose`,
and `k8s-secret`; `--uid` requires root or the current UID. `--name` labels keys.
Repeat the same directory after an interruption; its provisional seed is reused
with idempotent registration. Use a new directory to rotate. No private key
appears in command output. `--all` requires an explicit comma/whitespace list
or file through `--apps`. Core and Gateway are reserved; stopped apps and oauth
are allowed. At most two unexpired, unrevoked keys are active per app. Listing
accepts `--page` and `--per-page` (default 100, maximum 500). Enrollment alone
does not change runtime configuration. The CLI refuses revoked or expired keys
and disabled accounts; listings include separate key and account statuses.

New keys have no OAuth issuance grant by default, even for `oauth` and during
rotation. `--grant oauth:issue` assigns it to each new key named in the command;
repeat the flag for every issuer rotation. `--no-grant` explicitly selects no
grants and cannot be combined with `--grant`. Repeating an existing enrollment
keeps its original grants. To withdraw issuance, create and deploy an ungranted
replacement, then revoke every granted key for that app. Listings include
`grants`. Issuance uses clients and grants registered in Cloud's OAuth registry.


## Administrator login and step-up

A normal `cld login` requests `read write`. With a person's current administrator
role, this reads NATS, Sync, app events, Core app status, settings status and
Pulse administration. The server checks the role on every request. Removing
the role ends access with the same token. A standalone OAuth client has no
administrator role, even when its token contains `admin`.

Routine configuration uses `write` plus that role. App access repair, Sync
recovery, app-event replay/acknowledgment/recording, Pulse store credentials and
backend actions, Pulse base recovery/orphan deletion, Studio machine servers
and secrets, and Files machine provisioning/grants retain their explicit
`admin` requirement. To perform an authorized action, obtain a short-lived
login through browser or device approval:

```bash
cld login admin-step-up --server https://cloud.example --device --ttl 15m \
  --scope 'openid profile email offline_access read write admin'
cld --profile admin-step-up admin sync --help
cld logout admin-step-up
```

Approve the code in your browser as the administrator. `--user` (Cloud Login)
does not issue `admin`; adding it to a token never grants the person that role.
Commands still require their normal `--yes` confirmation.

## Configure the instance and applications

Use `--help` to inspect a command's positional arguments. Named JSON setters
below take `--from <file|-> --yes`. Input follows the same schema as the UI API;
`cld api-docs` describes the fields. Reads accept `--query '<URL query>'` when
filters or pagination are needed.

| UI area | CLI |
| --- | --- |
| Navigation/app bar | `admin rail show`, `rail set`, `rail cache-clear --yes` |
| AI projects and access | `admin ai projects list`, `access list\|grant\|set\|revoke`, `projects delete` |
| Geo provider and budget | `admin geo status\|usage`, `geo key set\|remove`, `geo budget set` |
| Signing keys and mandates | `admin identity keys status`, `identity mandates list` |
| Exact directory shares | `admin directory-shares list\|grant\|revoke` |
| Capability execution journal | `admin capabilities summary`, `executions list\|show` |
| Browser/Web Vitals | `admin telemetry browser` |
| Account lifecycle reports | `admin lifecycle deleted-accounts\|reminders\|health`, `lifecycle run` |
| Retention | `admin retention show`, `admin logs retention show\|set`; telemetry periods through `settings set --app gateway-ops` |
| NATS diagnostics access, Gateway Ops and network lists | `admin settings list --app gateway-ops`; `settings set ... --app gateway-ops` |
| Notebook settings and cron | `admin settings list\|set --app notebooks` |
| Grids settings | `admin settings list\|set --app grids` |
| Chat instance policy | `admin settings list\|set --app chat` |
| Weather settings | `admin settings list --app weather`, `admin weather config set\|reset` |
| Files configuration | `filesv2 admin configuration get\|set\|reset` |
| Files machine storage and grants | `admin files machines list\|create`, `machines grants list\|grant\|revoke` |
| Contacts administration and recovery | `admin contacts list`, `contacts access list\|grant\|set\|revoke` |
| Spaces administration and recovery | `admin spaces list`, `spaces access list\|grant\|set\|revoke`, `spaces delete` |
| Chat health | `admin chat status` |
| Proxy authentication policy | `admin proxy-auth list\|show\|add\|set\|delete` |
| Pulse policy, limits and internal targets | `pulse admin policy set`, `bases limits`, `targets add\|remove` |

`admin settings apply --from <file|-> --yes` applies Core updates and resets
atomically. `settings reset <key> --yes` restores one Core default. Saved
backend checks use `settings test pdf|storage|freeipa --yes`; manual AI
enrichment uses `ai enrichment run --yes`. On success they print `ok: true`, a
message, and the check's details, not `saved`.

Core settings, AI execution limits and instance network allowlists use
`admin settings list|show|set`. Existing commands continue to own outgoing mail,
AI models/quotas, OAuth clients, app keys and grants, sign-in, account policy,
webhooks and resource access. Structured app setters preserve their validation,
connection checks and live rescheduling. Settings writes record keys and actor
in audit without copying submitted values.

Sync diagnostic reads redact payloads and raw error text with ordinary `read` scope. Use an explicitly approved `admin` step-up profile when unredacted dead-letter content is required.

`cld admin logs list` and `logs tail` default to the last 24 hours. Use
`--since 7d` (up to 31 days) to search older entries. JSON results include
`sinceHours`, the applied lookback.
