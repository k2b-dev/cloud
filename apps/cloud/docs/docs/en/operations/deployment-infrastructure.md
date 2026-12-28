---
title: Prepare deployment infrastructure
navTitle: Prepare deployment infrastructure
section: Operations
order: 1126
description: Prepare shared services, proxy headers, and service configuration before starting Cloud.
tags: [deployment, dependencies, infrastructure, configuration, bootstrap]
updated: 2026-12-28
---

# Prepare deployment infrastructure

Continue from [Deployment requirements](/en/docs/operations/deployment-requirements).

## Prepare the common infrastructure

| Requirement | Used for | Operator responsibility |
| --- | --- | --- |
| `linux/amd64` hosts | Published Cloud container images | Before upgrading an ARM host, build from source or stay on an earlier ARM64 release; see [Container architectures](/en/docs/operations/build-and-deploy#container-architectures). |
| Bun application images | One independently running service per app | Pull the `vX.Y.Z` release images or pin the digests from the release's `release.json`; `sha-*` tags are main-branch builds for staging. Core and every application report their `CLOUD_VERSION` through `/_cloud/ready` and the app registry. The gateway and the runner do not; read the `org.opencontainers.image.version` label of their images instead. See [Build and deploy](/en/docs/operations/build-and-deploy#choose-an-image-tag). |
| PostgreSQL 15 to 17 (17 recommended) | Identity, encrypted settings, app records, files, audit and workflow state | Supply `DATABASE_URL`, persistent storage, backups, and permissions for the release's migrations. Built-in apps share the database; Core and OAuth require this explicitly. Cloud needs the isolation level `READ COMMITTED`, the default of PostgreSQL, so do not set a stricter `default_transaction_isolation` for the server, the database or the role. Transaction pooling (PgBouncer `pool_mode=transaction`) is supported: Cloud holds no session-level advisory locks; migrations coordinate through transaction-scoped locks, setup runs on one replica of an application at a time through a NATS lease, and runtime work uses NATS leases. The pull request gate tests on 17 and the nightly run on 15. Once optional BM25 ranking is enabled, every server that runs the database, including replicas, restore targets and upgraded clusters, must keep `pg_textsearch` preloaded; see [Keep the library loaded](/en/docs/operations/deployment-requirements#keep-the-library-loaded-while-bm25-indexes-exist). |
| NATS JetStream 2.14.3+ | Registry, coordination, durable jobs, schedules and live events | Supply `NATS_SERVERS` and one `SYNC_NAMESPACE` shared by the deployment. Use persistent storage on three nodes (default `SYNC_REPLICAS=3`) and `max_payload: 16MB` for notebook updates. The JetStream account must fit every stream's configured byte limit times its replicas; see [Reserve JetStream storage](/en/docs/operations/deployment-requirements#reserve-jetstream-storage) for the budget per application. Production can use mounted credentials and TLS through `NATS_CREDS_FILE` and `NATS_TLS_CA_FILE`; both are optional in `compose.prod.yml`. The supplied Compose wires one shared credentials path into every application service; per-application NATS credentials or a separate system credential need per-service overrides of that shared environment. |
| Valkey / Redis-compatible service | Rate limits, caches and short-lived authentication flows | Supply `REDIS_URL`. JWT browser sessions do not use Redis session storage. |
| Private service network | Gateway-to-app traffic, public-key retrieval and Core broker calls | Make each advertised app address reachable. Do not publish individual app, database or coordination ports. Protect cross-host traffic with authenticated TLS or an equivalent protected transport. |
| Public gateway and HTTPS origin | Browser/API entry, callbacks, secure cookies and WebSockets | Configure DNS, ingress/TLS and `app.url` (`APP_URL` can bootstrap it). Preserve streaming, WebSocket upgrades and the `Origin` header: application live sockets signed in with a session accept only the origin of `app.url`. Only the gateway receives public application traffic. On the Cloud host, the gateway streams HTML and JSON with Brotli or gzip according to `Accept-Encoding`; ingress compression of these responses is not needed. Pass `Content-Encoding` through and do not compress or buffer SSE or NDJSON streams. Proxies and ingress must pass responses with `Cache-Control: no-transform` through without compression or any other transformation. Never let a proxy or optimizer strip HTML comments from pages (for example mod_pagespeed `remove_comments`): server-rendered islands carry their data in them and show an error without it. Pass the `Sec-Fetch-Site` and `Sec-Fetch-Dest` request headers through unchanged; on the Cloud host, the gateway keeps cross-site requests and subresource loads uncompressed. Cookie-less app-domain requests without `Authorization` also compress text, JavaScript, XML and SVG, including cross-site visits. Browsers that send no Fetch Metadata headers, such as Safari before 16.4, receive uncompressed answers. After the upload finishes (immediately for bodyless requests), a JavaScript deadline gives the app 240 seconds to send response headers, then the gateway answers `504 upstream_timeout`. A reverse proxy in front of the gateway must allow the upload time plus at least 5 minutes for response headers. This deadline is separate from application idle timers and the coarse upstream response-body idle limit; see [Silent HTTP requests](/en/docs/operations/scaling-and-shutdown#diagnose-silent-http-requests). |
| Clock synchronization | JWT expiry and short-lived invocations | Synchronize all hosts; invocation clock-skew tolerance is two seconds. |
| Browser for diagrams | Mermaid diagrams in Notebooks and rendered Markdown | Users on Safari need Safari 17.4 or later (iOS and iPadOS 17.4 or later). Mermaid 12 targets ES2024 and is not transpiled for older browsers. |

The repository's `apps/cloud/compose.yml` is **local development infrastructure**, not a
production storage or exposure policy. Its host-published ports, passwords,
floating helper-image tags and named volumes are development defaults.
`apps/cloud/deploy/compose.prod.yml` supplies application services, not Postgres, Valkey,
Filegate, Gotenberg, or Geo. Operators must supply the selected dependencies and
connect them to the application network. The provided production ingress assumes
an existing Traefik network and TLS configuration.

Back up Postgres together with the independent encryption secrets. Also back up
Filegate's home/group storage when used. Application attachments in Mail,
Notebooks and Spaces use Postgres; Grids keeps record files inside each base's
RSQL database; deploying those apps does not itself
require Filegate or S3. Notebook S3 snapshots are an optional export, not a
replacement for a Cloud database backup. See
[Secrets and persistent state](/en/docs/data/secrets-and-persistent-state).
If the database uses optional BM25 ranking, the server you restore into must
preload `pg_textsearch`; see
[Restore a backup without the library](/en/docs/operations/deployment-requirements#restore-a-backup-without-the-library).

Releases up to 0.8.0 held session advisory locks, which a transaction pooler
leaves behind on its pooled backends and which then reject writes as
`operation_busy`. When upgrading such an installation, release them once by
running `SELECT pg_advisory_unlock_all()` on each affected backend, or restart
the pooler so that its server connections are recreated.

There is no universal CPU, memory, disk or database-connection sizing guarantee.
Size for your app set, data volume, replicas and workload, and verify headroom
with representative traffic before production exposure.

Set the Postgres connection limit before the first start. Each process keeps a
pool of up to 10 connections, so plan 10 connections per container plus a
reserve for backups and administration. The complete application set of
`compose.prod.yml` held about 220 connections with one replica each and no
traffic. The Postgres default of `max_connections=100` is too small for it:
applications fail with `sorry, too many clients already` and restart. A limit
of 300 was enough for that set. To run with fewer connections, lower the
[SQL pool size](/en/docs/operations/runtime-configuration#sql-pool-size).

### File previews

Cloud creates `platform._cloud_previews` idempotently when an application that
registered a preview reader starts, under a transaction-scoped advisory lock. No per-application migration is
needed. Include this reserved table in the platform database backup contract.
Preview bytes live in the platform object store's default private bucket area,
confined to the application's package. They can be regenerated from sources.

Set `previews.max_bytes` in **Administration → Storage** beside the default
bucket limits. The default budget is 2 GiB across packages in the platform
database. Each running package removes at most 100 of its own previews every
ten minutes using the installation-wide recency ordering. An inactive package
cleans its objects after its runtime returns. Recency writes occur at most daily.

Without a configured object store, reads generate inline without saving bytes;
upload warmup does nothing. Failure memory still needs the database. Office
previews require the full Gotenberg 8.36.0 image, including LibreOffice;
`-chromium` images lack it and Office preview jobs end in `failed`. Conversion
uses the existing Gotenberg settings, output limit, timeout and concurrency
budget. Image and PDF decoding retain their isolated Linux workers.

Every application reserves two preview work streams of 2 MiB and two
dead-letter streams of 512 KiB before replication. Each work lane rejects new
jobs after 64 pending messages or its byte limit, preserving accepted work.
High and low lanes have one worker each, sharing a two-generator process limit.
Generation has a three-minute deadline; queued work expires after four hours.
See [File previews](/en/docs/platform/previews) for formats and source limits.

### Reserve JetStream storage

JetStream reserves each stream's byte limit on every node that holds one of its
replicas as soon as the stream exists, even while it stores almost nothing. At
three replicas on three nodes, every node reserves every stream once. Unless
`max_file_store` is set, a NATS server allows 75% of the disk space that is free
when it starts. NATS refuses a stream that does not fit with
`insufficient storage resources available`; when that happens during startup,
the application does not start. Set `max_file_store` on every node to a size
that its disk actually provides, and compare it with the reservation: the
monitoring endpoint `/jsz` reports `reserved_storage` and `config.max_storage`.

Each Sync job, queue, and topic has a work or event stream and a dead-letter
stream. Their byte limits come from the declaration:

- A job or queue declared without `retention` holds 256 messages at its payload
  limit, at most 1 GiB: 33 MiB at the default 128 KiB. Its dead-letter stream
  gets the same limit, so it reserves 66 MiB per replica. A typical Cloud job
  message stores about 500 bytes, so the budget holds tens of thousands of
  pending jobs. Past it, Sync discards the oldest pending messages, which is
  why durable state belongs in Postgres, from where recovery submits unfinished
  work again.
- A job, queue, or topic declared with `retention` reserves its declared
  `maxBytes` twice, unless it sets a smaller `deadLetterRetention`. Mail
  invalidations, Contacts and Spaces events, and the Notebooks snapshot job
  limit their dead letters to 256 at the payload limit, as Sync does by
  default; for example, 3 MiB for `mail:invalidations`.
- The [live updates](/en/docs/automation/live-updates) of an application use
  the topic `cloud:live:<application ID>`, which reserves 64 MiB plus 1 MiB of
  dead letters. Its `sync.owner` is `cloud`, not the application.
- A pump reserves 64 MiB.
- An object store reserves its declared `retention.maxBytes` once; it has no
  dead-letter stream.

Per replica, the built-in applications reserve:

| Application | Jobs and queues at the default | Larger streams, log and dead letters together | Reservation |
| --- | --- | --- | --- |
| Core, with the platform services it runs | 20 | [outgoing mail](/en/docs/operations/outgoing-mail) attachment store (`cloud-outgoing-mail-attachments`) 2 GiB and settled wakeups 4 MiB, AI turn streams 520 MiB, `cloud:live:core` 65 MiB, previous AI invalidations (`cloud-ai-invalidations`) 128 MiB until a later release removes them, FreeIPA backfill pump 64 MiB, app login hints 2 MiB, Cloud app pairing claim hints (`cloud:pwa-pairing-claims`) 2 MiB | 4.1 GiB |
| Gateway | 0 | `cloud-gateway-telemetry` 2 GiB | 2 GiB |
| Gateway Ops | 2 | none | 132 MiB |
| Grids | 1 | `cloud:live:grids` 65 MiB | 131 MiB |
| Mail | 10 | workflow wake hints (`cloud:workflow-wake`) 2 MiB, `cloud:live:mail` 65 MiB, previous invalidations (`mail:invalidations`) 1 GiB until a later release removes them, automation backfill pump 64 MiB | 1.8 GiB |
| Contacts | 0 | `cloud:live:contacts` 65 MiB, previous contact events 1 GiB until a later release removes them | 1.1 GiB |
| Notebooks | 2 | snapshot job 1 GiB, [document log](/en/docs/operations/notebooks-document-log) 1 GiB, workspace events 512 MiB, awareness 128 MiB | 2.8 GiB |
| Spaces | 0 | `cloud:live:spaces` 65 MiB, previous item events 1 GiB until a later release removes them | 1.1 GiB |
| Pulse | 6 | none | 396 MiB |
| IPA Hosts | 1 | none | 66 MiB |

Pulse's six default jobs are `pulse:metrics:scrape`, `pulse:rollup:hourly`,
`pulse:retention`, `pulse:base-lifecycle`, `pulse:base-usage`, and
`pulse:base-checkpoint`. Its scheduler `pulse` checks due scrapes every minute,
submits hourly calculation at minute 23, and runs retention at 03:17 UTC.
It also checks due SQL alerts and source freshness and resolves notification
recipients every minute. Those scans are bounded and resume from PostgreSQL
state on later ticks; they do not add per-base Sync resources. Alert events
store `app.locale` as delivery metadata, including for retries after a language
change. Its six schedules share four local handler slots. Scrape, rollup, and
retention dispatch may briefly wait when all slots are occupied; each schedule
remains serial across replicas, and the existing three global SQL slots still apply.
Shutdown stops new scans and cancels in-flight alert SQL before draining workers.
An intentional cancellation releases its owned claim for a later tick without
recording an alert failure or sending a notification.
Scheduler `pulse:stores` sweeps unfinished lifecycle work every minute,
measures usage every five minutes, and writes checkpoints on the hour.
Scheduler definitions are separate from the six jobs in the reservation table.

Together, that is about 14 GiB per replica for every built-in application.
On an installation that ran the old Grids, its streams (`grids:records`,
`grids:workflow-record-events`, and its workflow, run and metadata events)
keep their reservation until they are deleted; the new Grids does not use them.
Size `max_file_store` for the applications you deploy with headroom for
standalone applications, and check the live reservation of your account:

```sh
curl -s 'http://127.0.0.1:8222/jsz?accounts=true&streams=true&config=true' \
  | jq -r '.account_details[].stream_detail[]? | select(.config.max_bytes > 0)
      | [.config.metadata["sync.owner"], .config.metadata["sync.kind"], .config.metadata["sync.id"], .config.max_bytes] | @tsv'
```

Releases up to 0.24.0 gave every job and queue without `retention` 1 GiB per
stream, and the dead-letter streams of `grids:records`,
`grids:workflow-record-events`, `mail:invalidations`, contact events, item
events, and the notebook snapshot job 1 GiB each: about 97 GiB per replica for
the same applications. A later release lowers the byte limit of these streams
in place when it starts or first uses them, and keeps their pending messages
and dead letters. A job or queue stream that already holds more than the new
limit keeps its old limit, and the application logs
`Kept the byte limit of a Sync stream that holds more than its new limit`;
the job or queue keeps working, and a later start lowers the stream once it
holds less. No consumer processes the four topics among them, so their
dead-letter streams are empty and always take the new limit.

The change is one-way. A 0.24.0 or older process refuses a lowered stream with a
`ResourceDriftError` on `max_bytes`: during a rolling upgrade, an older process
that restarts or first uses such a job, queue, or topic fails, and after a
rollback the applications do not start. Before you roll back, make sure
`max_file_store` on every node fits the old reservation again, then raise every
lowered stream of the namespace with a `nats` context for the Cloud account:

```sh
curl -s 'http://127.0.0.1:8222/jsz?accounts=true&streams=true&config=true' \
  | jq -r --arg ns "$SYNC_NAMESPACE" '.account_details[].stream_detail[]?
      | select(.config.metadata["sync.namespace"] == $ns)
      | select((.config.metadata["sync.kind"] | IN("job", "queue"))
          or (.config.metadata["sync.id"] | IN("grids:records", "mail:invalidations",
                "cloud:contacts:events:changes", "cloud:spaces:events:items")))
      | select(.config.max_bytes > 0 and .config.max_bytes < 1073741824) | .name' \
  | while read -r stream; do nats stream edit "$stream" --max-bytes 1073741824 -f; done
```

The query also selects jobs and queues that declare a `retention` or
`deadLetterRetention` below 1 GiB themselves. No built-in application did so
in 0.24.0; leave out such streams of your own applications, which `sync.owner`
names.

## Pass client addresses through the reverse proxy

Applications rate-limit and audit requests by client address, including
sign-in and device pairing. Behind a reverse proxy such as Traefik, the gateway
only sees the proxy's address, so the proxy must name the client in
`X-Forwarded-For`, and the gateway must trust the proxy to do so.

The `gateway.trusted_proxies` admin setting lists the IP addresses or CIDR ranges of trusted
proxies. The gateway reads `X-Forwarded-For` from right to left, skips every
trusted proxy, and takes the first other address as the client. It forwards
that address as `X-Real-IP` and as the first entry of `X-Forwarded-For`,
followed by the trusted proxies it passed through. Entries further left came
from the client and are dropped. A request from a peer outside the list keeps
the peer's own address, whatever its headers claim. A malformed entry ends the
search at the last trusted address.

The default trusts loopback and private networks: `127.0.0.0/8`, `::1/128`,
`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` and `fc00::/7`. It covers the
supplied `compose.prod.yml`, where Traefik reaches the gateway over a Docker
network and replaces any `X-Forwarded-For` a client sends. Keep the default
there, or set the Traefik network's subnet from
`docker network inspect traefik` to trust only Traefik.

The default trusts every client on a private network as well. Such a client can
name any address and escape per-client limits whenever its own
`X-Forwarded-For` reaches the gateway: when it connects to the gateway
directly, or when the proxy appends to the client's header instead of
replacing it, as nginx does with `$proxy_add_x_forwarded_for`. If clients can
connect from private or IPv6 unique local addresses in such a setup, set
`gateway.trusted_proxies` to the proxy's exact address or subnet.

| Setup | Value |
| --- | --- |
| Traefik as supplied, or another proxy that replaces the client's `X-Forwarded-For` | Default, or the proxy's subnet |
| A proxy that appends to the client's `X-Forwarded-For`, with clients on private networks | The proxy's exact address or subnet |
| Clients reach the gateway directly from a private network | The proxy's exact address, or `127.0.0.1` when there is no proxy |
| A CDN or load balancer in front of the proxy | Add its published address ranges; otherwise every client shares the CDN's addresses |

The proxy must replace or append to `X-Forwarded-For`, never pass a client's
header through unchanged. Traefik replaces it by default; do not enable
`forwardedHeaders.insecure` or trust client networks in its
`forwardedHeaders.trustedIPs`. To verify, sign in from two networks: rate
limits and audit entries must show different addresses, not the proxy's.

A public proxy or CDN in front of the gateway that is absent from
`gateway.trusted_proxies`, such as Cloudflare, makes Core see the proxy's
address. Sign-in places and network names will then describe the proxy instead
of the person when those details are used; see
[Sign-in locations](/en/docs/operations/sign-in-locations). Private-network
proxy addresses are ignored by the place lookup, but those proxies still need
to be trusted for rate limits.

Changes to `gateway.trusted_proxies` take effect after restarting each gateway. Invalid stored lists stop gateway startup with a CLI repair hint. The deprecated `GATEWAY_TRUSTED_PROXIES` variable only bootstraps an absent setting.

## Assign configuration to the correct service

Inject secrets at runtime, never into image build arguments, browser bundles,
or Git. Cloud settings, including provider credentials, are configured through
administration; do not invent environment names for settings without a declared
environment fallback.

| Configuration | Recipient | When required |
| --- | --- | --- |
| `DATABASE_URL`, `REDIS_URL`, `APP_SECRET` | Built-in application services | Common application baseline. Every app must use the same stable `APP_SECRET` for encrypted settings and credentials. The gateway also receives Postgres, Valkey, NATS and the same `APP_SECRET` to validate encrypted settings before serving HTTP; it does not receive Core signing credentials. |
| `CLOUD_IDENTITY_KEY_ENCRYPTION_KEY` | **Core only** | Core identity issuance; generate an independent 32-byte key as 64 hex characters. `CLOUD_IDENTITY_NEXT_KEY` / `CLOUD_IDENTITY_PREVIOUS_KEY` are temporary rotation inputs, also Core-only. |
| `CLOUD_OAUTH_BROKER_SECRET` | **Core and OAuth only** | Deprecated legacy authentication for OAuth without an app key. Generate an independent 32-byte secret as 64 hex characters. Prefer an enrolled `oauth` app key; retain the secret only for the parallel release. |
| `CLOUD_CORE_INTERNAL_ORIGIN` | OAuth, background broker callers, resource-derived app discovery, and managed Assistant code hosts | Direct private Core origin, not the gateway. Compose supplies it. Code hosts use it for turn-bound capability callbacks and binary streams. |
| `CLOUD_APP_CREDENTIAL` | Optional host-run app override | Core automatically issues and rotates app-bound `identity:invoke` credentials over NATS. No per-app Compose secret is needed. An explicit override wins among legacy credentials; a configured app key takes precedence. OAuth does not use this credential. See [runtime configuration](/en/docs/operations/runtime-configuration#shared-infrastructure-trust-limit) for the shared-infrastructure trust limit. |
| `CLOUD_OAUTH_JWKS_ORIGIN` | JWT-verifying applications | Deprecated OAuth public-key transport override. Without it, applications use Core through `CLOUD_CORE_INTERNAL_ORIGIN`, then the public issuer. Core identity keys use `CLOUD_CORE_INTERNAL_ORIGIN`; the deprecated `CLOUD_IDENTITY_JWKS_ORIGIN` override is still honored this release. Neither value grants signing authority. |
| `APP_URL` | Gateway and application services | Initial public URL; saved `app.url` takes precedence. Built-in images run in production mode on port 3000. |
| `GOTENBERG_URL` | Application services | Optional initial Gotenberg URL for PDF rendering; saved `gotenberg.url` takes precedence. Dev Compose sets `http://gotenberg:3000`. |
| `ADMIN_LOGIN_TOKEN` | **Core only** | Temporary first administrator access on a fresh installation; no production default. Remove after configuring and verifying normal administrator sign-in. |

See [Runtime configuration](/en/docs/operations/runtime-configuration) for the
complete identity configuration, validation behavior and broker-secret rotation.
See [Identity key operations](/en/docs/operations/identity-key-operations) for
signing-key rotation, KEK recovery and revocation. Keep these secrets independent;
`APP_SECRET` is not a signing key or an OAuth broker credential.

Managed chat `code_run`, including API clients and `cld assistant --detach`,
executes on the Code runner pool. Deploy Core,
Assistant and the runner together with the current schema. An unavailable or
saturated runner produces a visible tool error; the Assistant never falls back
to Chromium. Scheduled chat routines are retired, and Studio RSQL
`database` grants are unavailable in runner chat scripts. Use application
capabilities for data access.

Lasting Code can use its own lazy database through the shared application
connection. Configure RSQL 1.4.0 through `rsql.url`, secret `rsql.api_token` and
`rsql.allowed_targets`. Existing Code connection settings migrate automatically;
see [Shared application databases](/en/docs/operations/runtime-configuration#shared-application-databases). No environment variable is needed.
`core.code.database_bytes` limits each Code's storage. Keep the original RSQL
server reachable for execution and deletion; changing the URL does not migrate
databases. Code without database calls continues to run without RSQL.

Application database imports use the shared RSQL connection. An application
must configure a positive storage quota on a private candidate database before
streaming an import; that quota also bounds the uploaded SQLite file. Cloud
bounds the whole transfer with `exportMs`. RSQL 1.2.1 separately limits stalled
reads through `read-timeout-ms` (15 seconds by default): the producer must keep
supplying data within that interval. RSQL also applies `max-import-bytes`
(`RSQL_MAX_IMPORT_BYTES`, 8 GiB by default); exceeding it returns
`413 import_too_large`. The effective upload size limit is the smaller of this
server limit and the target quota. Failed or cancelled uploads keep the
candidate private until the application verifies or removes it.

Grids v2 transfer jobs require the packaged SQLite rebuild subprocess under
`dist/assets/`, Postgres artifact storage and NATS JetStream. Rebuilds run in
a separate Bun process that shares the container memory limit with Grids.
Cancellation and the rebuild deadline kill and reap that process before
releasing the transfer slot. Provide writable, container-local,
disk-backed temporary storage for the input, rebuilt output and SQLite work
files; a memory-backed temporary directory counts toward container memory.
Startup and minute recovery ticks sweep a bounded number of user-owned mode-0600 `grids-transfer-*`
files whose modification time predates process start and is at least ten
minutes old. The sweep tolerates container PID reuse and preserves fresh files
and symlinks. A fast restart needs no container recreation: later ticks remove
leftovers after the ten-minute grace period. Sweep failures are logged without
blocking startup. `rebuild_timeout` and `rebuild_killed` leave a visible failure
with retry; warning logs include the exit code, signal and final 4 KiB of stderr.
Before enabling large imports, run the memory benchmark and provision its
combined parent/child memory peak plus headroom for ordinary traffic and filesystem caching.
Each requester can retain at most twice the
configured base budget in transfer reservations. Exports reserve the source
namespace quota; lowering `grids.base_bytes` can prevent exporting an older
base whose quota exceeds twice the new budget. Export retries must reserve
the full quota again and can return 429 while retained artifacts occupy the
remaining budget. See
[Grids transfers](/en/docs/reference/grids-transfers#operate-transfer-jobs)
for the benchmark, lease deadlines, recovery and artifact retention.

Chat jobs share runner admission and execution budgets. Their fixed wall-clock
budget includes queue and approval time; the JSON bridge also limits each file
or capability transfer, including base64 overhead. See
[One-off chat jobs](/en/docs/platform/code-runs#one-off-chat-jobs) for exact
limits. View files remain ordinary chat files under `/views` and count toward
the per-chat file budget.

Notebooks PDF charts and browser print copies now use the eight-color UI
palette, including violet for the fourth series. Notes share-image charts
use the same palette. Previously exported PDFs and preview images may have
different series colors; values, geometry and explicit semantic colors are
unchanged. No configuration or data migration is required. Hosts that load
the chart stylesheet retain their existing drawing markup.

Assistant packages the runner prelude, worker and lazy CSV, sheet, finance and
PDF-reader chunks. Preserve these outputs when packaging a custom image.
`cloud.chart()` remains available for script-generated PDF markup, while native
chat views use the shared chart renderer.

### Assistant execution host

The Assistant image contains no Chromium or Playwright runtime. Chat scripts
run on workerd in the Code runner; PDF generation uses Gotenberg. Keep one
Assistant replica: host ownership and pending approvals live in that process,
with durable records for deduplication. A call whose host is lost fails visibly
and is never replayed.
