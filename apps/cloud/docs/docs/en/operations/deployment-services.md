---
title: Prepare application dependencies
navTitle: Prepare application dependencies
section: Operations
order: 1131
description: Select application dependencies and configure optional services before testing features.
tags: [deployment, dependencies, infrastructure, configuration, bootstrap]
updated: 2026-12-27
---

# Prepare application dependencies

Continue from [Deployment requirements](/en/docs/operations/deployment-requirements).

## Select applications and feature dependencies

**Baseline** below means Postgres, Valkey, NATS JetStream, `APP_SECRET`, completed Core schema
setup, and a reachable Core for authentication/authority operations. It is a
deployment prerequisite, not a claim that every app synchronously probes Core
at startup. A feature dependency is required when using that feature, not
necessarily to start its container.

Run the checks with an appropriately authorized test account and disposable
records. They are acceptance steps, not instructions to send production email
or mutate real data without approval.

### Platform and operations

| Service / app ID | Startup requirements | Feature dependencies and configuration | Functional check |
| --- | --- | --- | --- |
| Gateway (`gateway`) | Postgres, Valkey, NATS JetStream, `APP_SECRET` and private reachability to advertised app addresses | Upstream apps provide the routes. The gateway compresses HTML and JSON itself with Brotli or gzip according to `Accept-Encoding`, while preserving streaming. Ingress compression of these responses is not needed. Proxies and ingress must pass `Cache-Control: no-transform` responses through without compression or any other transformation. Ingress must pass `Content-Encoding` through, preserve WebSockets, and must not buffer or compress SSE or NDJSON streams, such as the `application/x-ndjson` lines of [universal search](/en/docs/platform/search#stream-results-as-applications-answer). Each process gets a random replica ID; the deprecated `GATEWAY_INSTANCE_ID` override is still honored this release. `gateway.trusted_proxies` names the reverse proxies allowed to set the client address; see [Pass client addresses through the reverse proxy](/en/docs/operations/deployment-requirements#pass-client-addresses-through-the-reverse-proxy). No independent signing secret. | Read `/health`, inspect registered routes, then request an actual app route through the public origin. |
| [Core](/en/apps/core) (`core`) | Postgres, Valkey, NATS JetStream, `APP_SECRET`, Core identity KEK; runs shared schema setup and starts identity maintenance | Runs AI workers and shared notifications. Optional SMTP, IMAP bounce polling, FreeIPA, AI providers, web push, Gotenberg and weather services are described below. `app.home_path` defaults to `/app/dashboard`: deploy Dashboard or choose an installed home route. | Sign in using the intended account provider; load the profile; verify session and invocation public-key endpoints. |
| [Gateway operations](/en/apps/gateway-ops) (`gateway-ops`) | Baseline; runs its operations lifecycle | Gateway snapshots and registered apps supply health/telemetry; outgoing health webhooks need reachable configured destinations. Optional metrics scraping uses `/metrics`. Settings include `gateway.health_check_schedule` and telemetry retention. | Open `/admin/apps` and `/admin/observability`; verify current app state and an observed request. |
| [Accounts](/en/apps/accounts) (`accounts`) | Baseline | Local accounts do not require FreeIPA. IPA users/groups require configured FreeIPA access; account emails use notifications as app `core` and require a [default outgoing mail sender profile](/en/docs/operations/outgoing-mail). | Read a local account and group; if IPA is enabled, verify directory connectivity and the intended group scope. |
| [OAuth](/en/apps/oauth) (`oauth`) | Baseline; same database as Core; direct Core origin and an enrolled `oauth` app key (or matching legacy broker secret). Readiness probes Core before OAuth migrations. | Register external clients with exact callbacks and access rules. OAuth needs no workload credential and never receives Core's KEK. | Fetch discovery, then complete a test authorization-code/PKCE flow and refresh a token. For headless CLI sign-in, also approve one `cld login --device` code at `/oauth/device` and, with Cloud Login approval enabled, one `cld login --user` request on a paired device. Discovery alone is insufficient. |
| [Proxy Auth](/en/apps/proxy-auth) (`proxy-auth`) | Baseline | Configure a proxy-auth client and the external reverse proxy's forward-auth/callback integration. This is not an OAuth-client requirement. | Check denied and permitted access to one test upstream through that reverse proxy. |
| [API Docs](/en/apps/api-docs) (`api-docs`) | Baseline | Registered applications must publish reachable OpenAPI endpoints to appear as usable sources. | Open `/app/api-docs`, select an installed app, and load its specification. |
| [Dashboard](/en/apps/dashboard) (`dashboard`) | Baseline | Selected widget-provider apps and Core's widget proxy; no fixed requirement to install every provider. | Open `/app/dashboard`; verify a selected provider's widget and its unavailable state when that provider is absent. |
| [Pulse](/en/apps/pulse) (`pulse`) | Baseline; included in development and production Compose; boots ready before ClickHouse setup | [Dedicated ClickHouse 26.9+](/en/docs/operations/deployment-requirements#provide-clickhouse-for-pulse) is required to use Pulse. A Cloud admin connects it under Administration → Pulse. Each base owns a database and read user. Ingestion requires configured sources, source-bound credentials and producers. The release workflow publishes the Pulse image. | Ingest a disposable batch through its source credential and inspect source health. |

### Work applications

| App ID | Startup requirements | Feature dependencies and configuration | Functional check |
| --- | --- | --- | --- |
| [Contacts](/en/apps/contacts) (`contacts`) | Baseline | No additional external service for contact books and records. Cross-app use requires whichever consumer/provider is selected. | Create and read a disposable contact in a test book; verify another account's access boundary. |
| [Files](/en/apps/filesv2) (`filesv2`) | Baseline; application-owned storage assignments | Filegate 7.1.0 with independent roots, backend token, a browser-reachable public origin outside Cloud cookie scope, and exact CORS origins. Instead of Filegate, or beside it, Files can keep Cloud storage in the [default bucket](/en/docs/operations/object-store#files-storage-for-local-accounts). Personal and group Cloud storage on Filegate requires local Linux identities; [machine storage](/en/docs/identity/files-machine-storage) uses independent ownership and explicit path grants without Unix provisioning in either store. FreeIPA requires valid POSIX identities and root `execution: true` with the explicitly configured Unix-execution daemon privileges. Set `managed: true` only for exclusive Filegate writers; keep it false with external writers. File references survive rename and move only on Filegate 7 roots with `index: true` and `managed: true`. Optional: Collabora Online 26.04 or later with its own browser-reachable address and TLS; Collabora must reach Cloud's public address (or the configured WOPI origin) and Cloud must reach Collabora. Several Collabora instances need sticky routing on `WOPISrc`. | Inspect existing storage in `/admin/filesv2`, browse an authorized directory and download through a lease. Verify external filesystem additions and denied access. With Collabora configured, open one `odt` from two sessions, save, and inspect history according to the root cooldown. Verify conflicts on managed roots; unmanaged roots provide only best-effort conflict checks. Test the real mount and export before production acceptance. |
| [Grids](/en/apps/grids) (`grids`) | Baseline | Each base is its own database on RSQL through the [shared application database connection](/en/docs/operations/runtime-configuration#shared-application-databases); the SQL console needs RSQL 1.4.0, and RSQL needs `RSQL_WRITE_TIMEOUT_MS=30000` or higher. Record files are stored inside the base (`grids.max_file_size_mb` caps one file; `grids.base_bytes` sets the storage of a new base). Imports and exports need the packaged SQLite rebuild subprocess and disk-backed temporary storage, see [Grids transfers](/en/docs/reference/grids-transfers#operate-transfer-jobs). | Create a test base with a table and a record, upload a small file to the record, and run a query in the base's SQL console. |
| [Mail](/en/apps/mail) (`mail`) | Baseline; an unconnected mailbox is not proof of provider readiness | Mailbox synchronization and delivery require configured IMAP/SMTP endpoints, TLS, credentials and network-policy approval. Users connect their own mailboxes through IMAP/SMTP; managed Google/Microsoft browser authorization is not available. Incoming automations need Mail's workload credential and mandates; AI steps need AI configuration, Spaces actions need Spaces. Recipient suggestions and participant contacts need the contact-directory app, Contacts by default (**Administration → Mail → Contact directory** or `cld mail admin contact-directory`). | Verify a test mailbox connection and synchronization; send only to an approved test recipient. Exercise one permitted automation if enabled. |
| [Notebooks](/en/apps/notebooks) (`notebooks`) | Baseline | Live collaboration requires WebSockets. Notes and attachments use Postgres. PDF export requires Gotenberg. External images additionally require outbound HTTPS from the Notebooks container to a public image address without redirects. An export reveals the server's egress address and the export time to the image host. S3 snapshots need per-notebook endpoint, region, bucket and credentials; they are optional. `notebooks.reindex_cron` and `notebooks.snapshot_cron` schedule maintenance. BM25 ranking is optional; see [Optional BM25 search ranking](/en/docs/operations/deployment-requirements#optional-bm25-search-ranking). | Edit a test note from two sessions; reload it and download an attachment. If snapshots are enabled, run and inspect one snapshot. |
| [Spaces](/en/apps/spaces) (`spaces`) | Baseline | Live updates require WebSockets. Attachments use Postgres. Mail-backed invitations require Mail and an authorized sender/mailbox. Calendar weather uses the shared weather service; the Weather app UI is not required for that in-process feature. | Create a disposable item/event, verify live updates and reload; test invitations only if configured. |
| [Venues](/en/apps/venue) (`venue`) | Baseline | No additional external service for venue records, hours, shifts and feedback. Menu images need the platform [object store](/en/docs/operations/object-store); without it, a save with a new menu image answers 503 `storage_not_configured` and everything else works. Image addresses are public to anyone who has them. | Create a test venue and verify its public status page and intended staff-only access. With an object store, save a menu item with an image and open its address without signing in. |

### Directory and utility applications

| App ID | Startup requirements | Feature dependencies and configuration | Functional check |
| --- | --- | --- | --- |
| [Hosts](/en/apps/ipa-hosts) (`ipa-hosts`) | Baseline; starts the host-sync scheduler | Useful host data and mutations require FreeIPA and host/hostgroup privileges. With FreeIPA disabled, synchronization skips; enabling incomplete configuration causes sync failure. | Run a controlled sync and inspect mirrored hosts and its completion status. |
| [Assistant](/en/apps/assistant) (`assistant`) | Baseline; can serve its UI with AI disabled | Core owns AI execution. Configure AI profiles and access, then optional Firecrawl/PDF tools. Chat PDF generation/embedding needs Gotenberg with Factur-X and request-directory isolation support (development uses 8.36.0); local Finance APIs and PDF text extraction need no Gotenberg. Cross-app tools require their provider apps and current user permissions; the Assistant container does not need the OAuth broker secret. | Send a short test prompt, observe streamed output and durable history; test one permitted read-only tool. Run a database-free script. |
| [Tools](/en/apps/tools) (`tools`) | Baseline | Browser utilities need no extra backend. Markdown-to-PDF and PDF page operations need Gotenberg; page operations require its PDF-engine and ExifTool metadata routes (8.36.0). Document extraction uses the native dependency bundled in the app image, not a separate Gotenberg conversion service. Speed tests need sufficient proxy/body/streaming limits; webhook delivery needs approved egress. | Open `/tools`; check a browser utility and, if enabled, convert a small document or Markdown PDF. |
| [Quotes](/en/apps/quotes) (`quotes`) | Baseline | Fresh quotes require outbound HTTPS to `zenquotes.io`; no provider-key setting. This app has API/widget routes, not an `/app/quotes` page. | Read `/api/quotes` or its Dashboard widget and verify quote data. |
| [Weather](/en/apps/weather) (`weather`) | Baseline; Core owns the weather schema migration | Forecasts need outbound HTTPS to `api.brightsky.dev`. City search additionally needs Core’s secret `geo.api_key` and available geo budget; optional `weather.default_lat` / `weather.default_lon` select a default location. | Search a German city and load its forecast; verify forecast and city-search dependencies separately. |

## Configure optional services before testing their features

These are shared service settings, not additional mandatory containers for
every app. A feature executes in its owning service: for example, AI provider
egress is needed from Core, while Mail needs access to its mailbox providers.

| Feature | Configuration and dependency | What to verify |
| --- | --- | --- |
| Platform email | A default [outgoing mail sender profile](/en/docs/operations/outgoing-mail) and a reachable SMTP server. Core also needs IMAP egress only for profiles with bounce polling enabled. | Test the profile through Administration → Outgoing mail or `cld admin outgoing-mail profiles test <key> --to <address>`. Magic links, password-reset emails, and email notifications use outgoing mail as app `core` and need this independently of installing Mail. Notification batches follow the default profile's pace. |
| FreeIPA | `freeipa.enable`, connection, service credentials, trusted CA and group rules. Configure and explicitly enable the integration in Core administration; environment bootstrap is not supported. | Follow [FreeIPA setup](/en/docs/operations/freeipa), test TLS/login, and preview sync scope before directory changes. |
| AI | `ai.enabled`, provider connections, models, variants, class/tool assignments and model access grants | Follow [Models and providers](/en/docs/ai/models-and-providers). An installed Assistant is not an enabled or authorized model. Private models need reachable inference endpoints; hosted models need provider credentials. |
| AI web tools | `ai.firecrawl_api_key` and provider egress | Test the selected web tool; this is not required for basic chat. |
| HTML/Markdown PDF | `gotenberg.url`, optional `gotenberg.username` / `gotenberg.password`, and configured limits/timeouts; [keep Gotenberg offline](/en/docs/operations/deployment-requirements#keep-gotenberg-offline) | Follow [PDF and templates](/en/docs/platform/pdf-and-templates). `GOTENBERG_URL` can bootstrap `gotenberg.url`; Dev Compose sets it to `http://gotenberg:3000`. A saved setting wins. |
| Browser push | `notifications.web_push_public_key`, `notifications.web_push_private_key`, browser subscription/permission and outbound push-service access | Test native notification delivery to an opted-in browser with Cloud visible and with no open Cloud tab. Notification history does not depend on browser push. |
| City search | Core’s Geoapify EU service (`geo.api_key`) | Sign-in required. Core `address.autocomplete` suggests up to five German cities for at least three characters and charges the installation-wide geo budget. `GEO_NOT_CONFIGURED` means an administrator must configure Core. `GEO_BUDGET_EXHAUSTED` includes its scope and reset time. Forecasts for known coordinates remain independent. |

For S3 snapshots, enter credentials in the individual notebook's snapshot
configuration, not invented global S3 credential environment keys. Snapshots upload
to public storage by default; internal S3-compatible storage requires an operator
allowlist as described below. Files (`filesv2`) uses
the Filegate 7.1.0 root and lease API; see [Files](/en/apps/filesv2) and the
[Filegate upgrade procedure](/en/docs/operations/deployment-requirements#upgrade-filegate-to-710).

The command `filegate status` calls the configured `public_url`, not the local
listener. Do not use it as the container healthcheck when the reverse proxy for
that address routes only to healthy containers, as Traefik does: the proxy then
waits for Filegate and Filegate waits for the proxy. Check
`https://files.example.org/v1/system` from outside instead. It answers `401`
without a token when DNS, TLS, proxy and Filegate work.

Cloud refuses person- and administrator-chosen outbound requests from the Webhook Tester,
workflow HTTP steps, assistant file downloads, web push, Mail endpoints, Pulse metrics sources, Notebook S3 snapshots, Notebook PDF external images, health webhooks, Geo city search, Core Code RSQL, and outgoing mail SMTP and bounce IMAP connections to
loopback, private, link-local, shared, and other reserved addresses, including
names that resolve there. A failed DNS lookup also refuses the request. An
address in the well-known NAT64 prefix `64:ff9b::/96` is judged by the IPv4
address it embeds, so IPv6-only servers with DNS64 still reach public IPv4
hosts. To test an internal service, use an address that is public from the
server.

Administrators can allow internal administrator-configured endpoints with the settings
`gateway.webhook_allowed_targets` owned by Gateway operations (default empty,
public targets only),
the platform-owned `rsql.allowed_targets` (default `rsql`, for all application
database connections; edit under **Administration → Code → Limits**), and
`outgoing_mail.allowed_targets` owned by the platform (default empty, covering both SMTP
and bounce IMAP). Administrators edit them under **Observability → Health
check** and under
**Base settings**. Each accepts exact host names, IP addresses and CIDRs.
`host:port` and `[ipv6]:port` restrict a host or IP to one port (1–65535, no
leading zeros); bare hosts, IPs and CIDRs still cover every port. CIDRs cannot
include a port. A saved list replaces the default and applies to new requests or connections. Invalid entries, including `/0`, are rejected on write. The deprecated environment variables bootstrap absent settings once; invalid bootstrap input is ignored with a warning.
The HTTP transports for these endpoints never follow redirects; health
webhooks previously followed them. They request identity encoding and reject
compressed responses. IMAP tries every validated address. SMTP connects to one
validated address per delivery attempt; retries move to the next address, and a
test send checks each address in turn on connection failure before sending once.
The test send opens a separate connection to verify the selected address and
authentication first. Both SMTP and IMAP preserve the original host name for TLS
certificate verification.

**After this update:** Existing installations whose health webhooks, outgoing
mail SMTP/IMAP profiles or rsql URL point at internal hosts other than
the defaults fail with a clear reason until the operator sets the corresponding
setting. Stored configuration stays. Mail delivery policy refusals remain retryable
until the message deadline. Use narrow entries and retain `rsql` in an
explicit list if the shipped containers must stay reachable.

Cloud admins release internal metrics targets per Pulse base under
**Administration → Pulse → Internal targets**, or with `cld pulse admin targets`.
Use an exact host/IP, a host with one port (`web-01:9100`, `[fd00::5]:9100`), or
the smallest required CIDR range. A bare host or range covers all ports. `/0`
is refused. Exact host entries trust all validated addresses for that name;
reserved names need an exact host entry. Pulse checks at save time, every
scrape and every redirect (at most three) and pins each connection. Revocation
takes effect on the next scrape. Responses must be uncompressed.

Notebooks operators can allow internal S3-compatible storage with
the `notebooks.snapshot_allowed_targets` admin setting, under **Settings** on
`/admin/notebooks`.
Use the narrowest entry: an exact host name, one IP address, or the smallest
required CIDR range. Host entries trust all validated addresses for that exact
name; reserved names need a host entry. Bare entries cover every port and path; use `host:port` for one port. `/0` and other invalid entries are rejected on write. Changes apply to new snapshot requests.
Failed and empty lookups still refuse an upload, even for listed names.

After this update, existing snapshot configurations that point at internal
storage fail with the reason "This S3 endpoint is on an internal network..."
and code `NOTEBOOK_SNAPSHOT_TARGET_BLOCKED` until the operator allows the
target. Settings and credentials stay stored. Snapshots now upload with
presigned PUT requests; object identities and paths stay the same. Redirects
are refused.
Transient storage failures (5xx, 429, 408, or connection loss) are retried up to
three times per object.

### PDF page operations

Tools exposes `POST /tools/api/pdf` for authenticated, in-memory merge, extract,
split, rotate and reorder operations. Use the same configured Gotenberg service;
it needs the PDF-engine routes and ExifTool metadata support provided by
Gotenberg 8.36.0. No new service or setting is required.

With the default renderer settings, an operation accepts at most 99 files and
98 total source pages, 10 MiB of input and 10 MiB of output. Renderer uploads
and downloads each have a cumulative 20 MiB work budget. Reordering or splitting
may hit that budget before the final output reaches 10 MiB. Larger operations
fail with HTTP 413; use fewer pages or smaller files. The limits derive from
the existing renderer size and timeout settings. See
[PDF operation budgets](/en/docs/platform/pdf-and-templates#budget-a-whole-operation).

Before enabling the API for users, check a small merge, selected-page extraction,
split ZIP, rotation and reorder against the installed renderer. Uploaded files
and results are not persisted by Tools. Each access subject can hold one of
two local upload places; a second concurrent request from that subject returns
HTTP 503. Unreadable or password-protected PDFs return HTTP 422. Keep Gotenberg
private and offline as below.

Files also uses this renderer for `POST /api/filesv2/bases/:baseId/pdf`.
It creates a new PDF beside the first source, with conflict renaming, and
leaves originals unchanged. Multi-source extraction merges first; both steps
share the existing deadline and work allowance. Enable ExifTool metadata
support so Files can identify encrypted sources. Check one merge, one
cross-file page extraction and a password-protected source before enabling
these actions. Cancellation stops pending reads, rendering and publication;
a file already committed remains available and can be moved to trash.
The API streams progress and a final result or localized error as NDJSON;
proxies must forward those lines without buffering.

### Keep Gotenberg offline

Cloud renders all HTML offline and loads assets only from request files and
`data:` URLs, so it never needs Gotenberg to load a URL or run JavaScript. Run
a Gotenberg instance dedicated to Cloud and let it enforce the same:

- start it with `--chromium-disable-javascript=true`;
- start it with `--chromium-allow-list='^file:///tmp/.*'`, which confines
  Chromium to local files in Gotenberg's working directory, `/tmp`. `data:`
  URLs keep working. If you use `--chromium-deny-list` instead, for example
  to block private address ranges, keep its default `^file:(?!//\/tmp/).*`
  entry, because setting the flag replaces the default;
- give the container no outbound network access: attach it only to a private
  network through which Cloud services reach it, with no route to other
  internal services, cloud metadata endpoints, or the internet.

Keep the Gotenberg API reachable only by Cloud services. Its other routes, such
as URL conversion, load remote content by design. After changing the flags,
render a PDF that contains an image, such as a Notebooks export of a note with
an image, to confirm that assets still load.

## Provide ClickHouse for Pulse

Provide ClickHouse 26.9 or newer as one node on the internal network, with its
own persistent volume. Keep the instance dedicated to Pulse: ClickHouse user
management is instance-wide, so the service user can alter any user, including
ClickHouse admins. Whoever operates ClickHouse as admin can read all Pulse data.

On virtual machines, test `SELECT JSONExtractString('{"key":"value"}', 'key')`
with the same CPU features and ClickHouse image as the service. If it reports
`UNSUPPORTED_ARCHITECTURE` from simdjson, set `allow_simdjson = 0` in
ClickHouse for all Pulse readers. Repeat the check with each read profile.
The read-only users cannot change this setting in a query.

Budget memory for the selected read profile and expected parallel work:
**small** allows 1 GB per read, **normal** 2 GB, and **large** 4 GB. The
maintenance profile allows 1 GB. Pulse admits three concurrent reads per
Cloud, one per base, with 20 waiting and a five-second wait deadline. Budget
**3 × the largest selected read profile + 1 GB maintenance + reserve**. With
normal profiles, provide at least **10 GB RAM**: 6 GB for queries, 1 GB for
maintenance, and at least 3 GB reserve. Large profiles need a larger memory
budget. Leave reserve for ClickHouse itself and storage merges.
Each read profile has fixed execution, scan, and result limits that readers
cannot override. A Cloud admin selects the profile and base limits under
**Administration → Pulse → Bases**.

A Cloud admin opens **Administration → Pulse → Data store** (`/admin/pulse`),
chooses the service password and requests the setup script. Run that script as
the ClickHouse admin once, with `clickhouse-client --multiquery` or equivalent.
It contains a salted password hash only and can be re-run to restore profiles
or update the service password. Then enter the address, service user and
password on that page, or use:

```sh
cld pulse admin store setup-sql --password-file /private/pulse.password
# Run the resulting script as the ClickHouse admin before saving the connection.
cld pulse admin store set --url http://clickhouse:8123 --password-file /private/pulse.password
cld pulse admin store check
```

The save checks reachability, sign-in, version, scoped rights and profile
constraints before replacing the stored settings. Failed checks leave the
saved connection unchanged and identify the failed check with a repair hint.
A `TIMEOUT` check means ClickHouse did not answer within the check limit. Check
its log and available resources, then run the check again. `UNREACHABLE` points
to the address, network or TLS instead.
Store passwords only through the page, a private file or stdin; never put them
in a CLI flag value or URL.

The Cloud admin owns this internal target. Pulse allows exactly the host in
the saved or submitted ClickHouse address, without environment configuration.
Requests connect directly to checked addresses and never follow redirects.
Remote response bodies are never echoed in errors. The answer time can still
tell a closed port from an open one, so the Cloud admin role carries reach into
the internal network that Cloud can connect to.

Pulse shares per-base value and byte quotas through Cloud Valkey across all
replicas and write paths. Buckets hold one minute’s allowance and refill
continuously. Throttled ingest returns `429 PULSE_BASE_THROTTLED` with
`Retry-After`; unavailable Valkey returns `503 PULSE_QUOTA_UNAVAILABLE` with
`Retry-After: 30`. Scrapes record the refusal and wait for the next tick.

SQL admission and hourly question quotas also use Valkey across replicas.
Slot leases expire after the maximum profile time plus HTTP and release
margin, so a dead replica cannot keep a slot indefinitely. The default quota
is 600 admitted questions/SQL per base per clock hour. Input errors and queue
refusals do not count. Exhaustion returns `429 QUOTA` with `Retry-After` and
the next hour’s reset time. Busy admission returns `503 BUSY` or `QUEUE_FULL`.
The quota is adjustable per base through the bases limits API and
`cld pulse admin bases limits`.

Every five minutes, Pulse measures storage and disk. A base at its storage
threshold refuses new values with `409 PULSE_BASE_STORAGE_FULL`; a base admin
can shorten retention or a Cloud admin can raise the threshold. Below 10% free
instance disk, all bases refuse new values with `503 PULSE_STORE_DISK_LOW` and
`Retry-After: 300`. Existing data stays readable. Pulse queues one notification
per crossing to direct user base admins (storage) or effective Cloud admins
(disk). Group base grants are not expanded. Delivery follows user preferences.

An unreachable store returns `503 PULSE_STORE_UNAVAILABLE` and
`Retry-After: 30`. The first failed write or disk measurement opens one outage
and queues a notification for each Cloud admin. A successful disk measurement
closes it and records recovery. Notification outbox rows commit with each
transition and are dispatched afterwards; background notifications use the
operator’s `app.locale` setting, and request-triggered outages retain the
request locale.

Pulse keeps the tables of its removed dashboards and overview
(`dashboards`, `dashboard_operations`, `dashboard_runs`, `overview_state`) and
the `saved_queries.pinned` column in Postgres, unused, until a later release
removes them. Keep them in the control-data backup
([Pulse dashboards and the overview are removed](/en/docs/reference/deprecations-and-migrations#pulse-dashboards-and-the-overview-are-removed)).

Back up all `pulse_*` databases with ClickHouse `BACKUP`, together with Cloud
Postgres and its encryption keys. Restore them as a consistent set.

Without a saved connection, Cloud and Pulse still report ready; Pulse data APIs
answer `503 PULSE_STORE_NOT_CONFIGURED`, and the Pulse page shows **Pulse is not
set up yet**. Administration remains available for setup. Production Compose does not provision ClickHouse; the operator supplies it.

Pulse verifies each base's checkpoint before accepting measurements, mirroring
sources, computing rollups, or pruning stored data, even while its startup scan
is still pending. An unavailable store refuses that work while other Cloud
applications can start normally.

After a restore, Pulse blocks measurement writes if the checkpoint differs
from Postgres or the database is missing. A Cloud admin can recheck a corrected
restore or recreate an empty database. Recreating removes measurements while
preserving sources, source credentials, settings, and access.

Within the 24-hour idempotency window, a completed receipt returns its saved
counts without quota or repeat writes while its reset generation and both
committed and pending checkpoint IDs match the currently validated base.
A checkpoint identity transition invalidates that completion. The next retry
replays the original acceptance time, event identities, and state plan, and
rebuilds missing metric-series mirrors. Replays pass ordinary write limits,
including quota, and can be refused until capacity is available. Only a
successful replay renews completion for the new identity. Existing receipts
from before this upgrade keep their acceptance times and plans; their first
retry must replay before completion becomes valid.

Raw metrics can remain longer than their retention period while an unexpired
receipt could need them for replay. This guarantee detects hourly checkpoint
mismatches; it does not detect per-batch data loss within a matching checkpoint.
Checkpoints do not recover data automatically. Restore both stores as a
consistent set.

Clearing a base increments its reset generation. An earlier scrape cannot
write measurements, scrape history, diagnostics, or source watermarks into the
cleared generation, even if its endpoint responds after the clear completes.
Clear also releases the previous scrape lease. An old worker cannot release a
new generation's lease or defer its rollups after a failure. The source
configuration and credentials remain available for the next scrape.
