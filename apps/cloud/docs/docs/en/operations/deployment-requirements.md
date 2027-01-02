---
title: Deployment requirements
navTitle: Deployment requirements
section: Operations
order: 1125
description: Choose Cloud applications and identify their infrastructure, secrets, feature dependencies, startup order, and verification checks.
tags: [deployment, dependencies, infrastructure, configuration, bootstrap]
updated: 2026-12-30
---

# Deployment requirements

Cloud application processes require Bun 1.4.4 or newer. Platform startup
rejects older runtimes because request SQL acquisition depends on that native
queue contract. Supplied images include the supported runtime; custom images
must meet this minimum too.

Use this reference before deploying a fresh Cloud installation or adding an
application. Choose the apps **and the features** you intend to use: a ready
container does not prove that its mail, AI, storage, or PDF integration works.

This page covers the gateway and every built-in application that a plain
`docker compose up` of production Compose starts, including **Pulse**. An
application behind the `unreleased` Compose profile has no row until its
release; see [Add a built-in application](/en/docs/operations/monorepo-development#add-a-built-in-application).
A standalone application can have additional requirements declared by its
author. Check the documentation and configuration shipped with the exact
release you deploy.

The production files are in the repository's `apps/cloud/deploy` folder. Run the
`docker compose -f compose.prod.yml` commands on this page there or in your own
copy of that folder.

In the supplied Compose files, an app ID such as `mail` maps to service
`app-mail`; the routing service is named `gateway`. The shared library, UI
package, CLI and desktop development tools are not additional server apps in
this service set.

## Remove the Capabilities application when upgrading

The built-in Capabilities application is removed from this release. Before
replacing your deployment files, stop and remove `app-capabilities` using the
previous Compose configuration:

```bash
docker compose -f compose.prod.yml stop app-capabilities
docker compose -f compose.prod.yml rm -f app-capabilities
```

Use your normal environment and infrastructure overlays for both commands.
Wait at least three minutes after the old service stops, so any remaining
registry lease expires before Core performs the database cleanup. Then deploy
the new release. For Kubernetes or a custom deployment, remove the
Capabilities workload and its service from your manifests. Remove its app-key
mount and secret from deployment configuration once the old service is gone.
The new release no longer publishes a Capabilities application image.

There is no application-specific compatibility or registration path. An old
container is an unknown application handled by the generic registry. Stop it
before upgrading: graceful shutdown withdraws its routes; otherwise its last
heartbeat lease expires within three minutes. Until expiry, an old route can
point to the stopped service and return a gateway error. Other applications
remain available.

**Upgrading permanently deletes the removed application's own records.**
Core removes its remembered registration and package assignment, app keys and
service accounts with their grants, settings and domains, rail entries and
chooser/consent preferences, notification definitions and deliveries,
approvals and remembered approval grants, app Skill
catalogs, app-owned Code, workflow runs/scopes and their AI admission/budget
state, event subscriptions/outbox data, and its own capability execution and
idempotency records. Explicit grants to this app are removed from other
workloads' mandates; affected active mandates are paused and audited.

Historical audit events, AI inference/quota and structured-run records,
outgoing-mail messages, logging data and other providers' capability execution
records stay, including executions called through the removed app. Core writes
one `app.removed` audit event only when it removes or changes rows; fresh
installations get no removal event. Direct counts separate deletions from
changes to surviving rows; foreign-key cascades delete additional dependent
rows. Revoked mandates owned by other applications stay unchanged. Other
applications' data stays. Back up the database before upgrading if you need
removed data.

On large installations this transaction can extend Core startup and hold
database locks while it deletes the old data. Wait for Core's readiness check
to pass before starting the remaining applications.

The application had no owned database schema or authored content, so there is
no application content to export and no separate export command. The database
schema named `capabilities` belongs to the platform and is kept. Its execution
history is deleted only where this application was the provider.

The platform capability API, mandates, `cld capabilities`, Assistant and provider
applications continue to work. Use `cld capabilities catalog` for discovery and
**Administration → Observability → Capabilities** for administrator inspection.
Saved links to `/app/capabilities` and calls to its catalog-search Query no
longer work after removal; update scripts or bookmarks that use that app.

## Code runner hosts

Production Compose starts the Code runner service. Before starting it, install
the matching Cloud release's AppArmor policy and seccomp file on every runner
host. Core and runner versions must be upgraded together. See
[runner host prerequisites](/en/docs/operations/code-runner) for the required
Linux features, file paths and verification probe.

## Upgrade Assistant page handoffs

Upgrade Core before Assistant to enable page cards after Code activation.
Core supplies the authorized page snapshot through its activation preview and
adds current page links to each Gustav turn. An older Core omits the optional
preview field, so Assistant shows the activation event without a page card.
The host turn hook now receives the execution signal. Optional page reads use
one 10-second budget and at most 20 Code candidates; their full instruction
fits the existing 32 KiB Assistant place-context envelope. A failed page read
logs under `core:code-chat-pages` and keeps the admitted turn running without
this additional context. Owner-provider failures log under `core:code-managers`.
See [page links after activation](/en/docs/platform/code-activation#page-links-after-activation).

## Check SDK names when upgrading applications

The application runtime now rejects conflicting Code SDK exports or camelCase
paths during capability registration. If startup reports an SDK name collision,
choose a distinct `sdkExportName` or capability path in the app declaration and
restart that application. Its previously accepted manifest remains available
while earlier replicas still run and renew its registration.
Upgrade all application runtimes to enforce this check across the installation;
older runtimes still publish without it. Existing Code method names remain valid.

## Wait for Mail during the Code upgrade

Production Compose includes application readiness healthchecks for Core and
Mail. During the coordinated Code upgrade, run the staged commands in
[Upgrade to Code](/en/docs/operations/upgrade-to-code#4-upgrade): Core, then
Mail with `--wait`, then the remaining services. Start Assistant only after
Mail's readiness check succeeds, so Mail can refuse unresolved old sends
before Studio cleanup begins. A running container alone is insufficient.
Custom deployments must probe `/_cloud/ready` on Mail before starting
Assistant; Compose does not enforce this order automatically.

## Remove the FAQ application when upgrading

The built-in FAQ application is removed from this release. **Upgrading
permanently deletes all FAQ entries**, including translations, audiences and
their order. Core drops the FAQ schema even when the application is absent.
The new release publishes no FAQ image.

Before stopping the old service, export your entries with an administrator
profile connected to the old installation. Choose an unused output filename:

```bash
cld --profile <admin-profile> faq list --json > faq-export.json
```

This command returns all entries, including IDs, translations, Markdown answers,
audiences, positions, and creation timestamps. It needs the old running FAQ app
and its installed `faq` CLI plugin; after removal, the API and this command are
unavailable. Keep the JSON export as the complete source copy.

To move the content into Notebooks, create a notebook and copy each question
and Markdown answer into a note, in the desired order. Keep language variants
in separate notes or sections. Review the notebook's sharing before copying:
FAQ audiences are not converted into notebook access. Notebooks requires
sign-in and notebook access; it does not replace anonymous FAQ publication.
Export before upgrading: after the migration,
the entries can only be recovered from a pre-upgrade backup or export.

Stop and remove the old service using your previous Compose configuration,
including your normal environment and infrastructure overlays:

```bash
docker compose -f compose.prod.yml stop app-faq
docker compose -f compose.prod.yml rm -f app-faq
```

Wait at least three minutes after the old service stops, so any remaining
registry lease expires before Core performs the database cleanup. Then deploy
the new release. For Kubernetes or custom deployments, remove the
FAQ workload and service from your manifests. Remove its app-key mount and
secret from deployment configuration after the service is gone. Core also
deletes the application's remembered registration, package assignment, app
keys and service accounts with their grants, settings and domains, rail
entries and chooser/consent preferences, notification definitions and
deliveries, approvals and remembered approval grants, app Skill catalogs, app-owned Code, workflow runs/scopes and their AI
admission/budget state, event subscriptions/outbox data, and its own capability
execution and idempotency records. Explicit FAQ grants are removed from other
workloads' mandates; affected active mandates are paused and audited.

Historical audit events, AI inference/quota and structured-run records,
outgoing-mail messages, logging data and other providers' capability execution
records stay, including executions called through FAQ. Core writes one
`app.removed` audit event only when it removes or changes rows; fresh
installations get no removal event. Direct counts separate deletions from
changes to surviving rows; foreign-key cascades delete additional dependent
rows. Revoked mandates owned by other applications stay unchanged. Other
applications' data stays. Back up the database before upgrading if you need
removed data.

Stopping the old FAQ service first is mandatory: restarting its old container
would recreate an empty FAQ schema. Remove it from automatic restart and
deployment configuration before upgrading. On large installations the cleanup
transaction can extend Core startup and hold database locks. Wait for Core's
readiness check to pass before starting the remaining applications.

You can remove the cached CLI module with
`cld --profile <admin-profile> plugins remove faq` after exporting.

There is no application-specific compatibility or registration path. An old
container is an unknown application handled by the generic registry. Stop it
before upgrading: graceful shutdown withdraws its live registration; otherwise
its last heartbeat lease expires within three minutes. The gateway and shell
then drop its routes and footer link. Until expiry, a stopped service can still return a gateway
error through an old route; other applications remain available. Core removes
the remembered FAQ listing during the upgrade.
Update bookmarks, integrations, and external links to `/faq`, `/admin/faq`, and
`/api/faq`; those surfaces are removed without a redirect.

## Applications start with a key file and Core address

This release supplies a Compose template that gives ordinary apps only
`CLOUD_APP_KEY_FILE` and `CLOUD_CORE_INTERNAL_ORIGIN`. Core and Gateway keep
their infrastructure environment. Core must migrate and become ready before
applications bootstrap. An unavailable Core blocks startup for up to five
minutes, after which the process exits and the deployment restart policy
applies. Existing running processes retain their connections during a Core
outage; new starts still need Core.

Follow [Upgrade applications to app keys](/en/docs/operations/app-key-upgrade)
for the required settings check, enrollment, file permissions, strict inventory
check, Kubernetes mount example and three rollback boundaries. Keep legacy
configuration until the checks and background/OAuth verification pass.
Environment overrides remain supported per value for third-party apps.

## App-domain routing and unknown hosts

**After upgrading the gateway, unknown Host headers receive HTTP 421.**
Cloud clients, monitoring routes other than health/readiness, and reverse-proxy
aliases must use the configured `app.url` host or the internal gateway service
host. A second site hostname needs a durable app-domain assignment; adding a
DNS record or forwarding `X-Forwarded-Host` alone does not enable it. Development
also permits loopback hosts. `/health` and `/_cloud/ready` remain available on
unassigned hosts for container checks; an assigned site's `/health` belongs to
its app.

Deploy Core first for the assignment table, then the gateway, then applications
with `public: true`. Configure Traefik's HTTP provider or Caddy's certificate
admission against the separate private gateway port `3001`
(`GATEWAY_INGRESS_PORT`). Keep this port off public ingress; it has no public
router or host-port mapping. Set `APP_URL` on the gateway too. The production
Compose uses the private alias `cloud-gateway-${CLOUD_HOST}` and sets
`GATEWAY_INTERNAL_URL` to its port `3000`; use that alias for ingress discovery
to avoid collisions on a shared network. `GATEWAY_INGRESS_ENTRYPOINT` defaults
to `websecure`. See [App domains](/en/docs/operations/app-domains)
for DNS, TLS, checks, and development setup.

## Upgrade public app sites

Deploy Core first: its settings migration creates `settings.app_domains`, the
app lookup index, and stored domain-check state. Domain assignment requires
an app ID already recorded in `platform.application_packages`; it does not
require the app to be running. Core adds the administrator domains API and
`cld admin apps domains` commands. Refresh the installed `admin` CLI module
when using a previously installed profile.

The gateway reads assignments within its five-second route refresh. Updated
apps must declare `public: true` and serve their separate public router.
Before Core's table exists, a gateway sees no assignments. Core's part adds
no environment variable or external service; checks use existing Valkey for
short-lived challenges. Core must resolve and reach each assigned host on
TLS port 443, including through hairpin NAT or split DNS where required.
See [Public site](/en/docs/build/public-surface#assign-and-check-domains) and
[App domains](/en/docs/operations/app-domains).

## Upgrade Core before v2 visitor pages

Visitor pages built with `MinimalLayout ui="v2"` link Core's `/public/v2.css`
instead of `global.css`. Core up to `cloud-v0.86.0` serves no `v2.css`; the
next release serves it and declares the route beside `/public/global.css`,
with the same caching. Deploy Core first in
a rolling upgrade, as for every release
([Roll out a release](/en/docs/operations/build-and-deploy#roll-out-a-release)).
An application on this `@k2b/cloud` that finds an older Core in the registry, which does not declare `/public/v2.css`, keeps linking
that Core's `global.css`. That sheet has neither the v2 frame of a visitor page
nor its v2 footer, so such a page shows the v1 footer and brings its frame
inline; it stays usable until Core is upgraded. The centered card of a page
with `measure` is a rule of the same sheet: until Core serves it, such a page
spans the window. Nothing else changes: no environment variable, no external
service.
This fallback covers only that frame and footer; it does not make a later
application release safe to run beside an earlier Core. It is removed once the
oldest supported Core is the release that serves `v2.css`.

## App-paid capabilities

Upgrade Core before deploying callers that use `appCaller()` or providers that
add `app` handlers. These calls require the enrolled Ed25519 app key and
`CLOUD_CORE_INTERNAL_ORIGIN`; a legacy workload token does not work.
Before declaring `geo:query`, upgrade any registry readers older than the
resource-reader release described below: those versions reject unknown
platform permissions. Built-in and third-party applications follow this same
upgrade order, as in
[Roll out a release](/en/docs/operations/build-and-deploy#roll-out-a-release).

The opted-in Core geo Queries have new schema hashes. Update older catalog
consumers to this release so they retain these Queries; recreate any prepared
capability call that reports a schema conflict. Existing interactive calls
through the upgraded Core broker continue to work. See
[App keys](/en/docs/operations/app-keys#app-paid-capability-calls) for shared
request and cost limits, audit migration and key revocation.

## Resource reader checks and discussions

Upgrade Core before deploying applications that declare resource containment,
standard reader views, or a `discussions` role. This additive runtime contract
keeps ordinary Types and readers available on older Core, but older releases
ignore the new role and omit generated app-only reader Queries.

Before any application declares `resources:readers`, upgrade Core, the gateway,
and all applications to this release or newer. Older registry readers reject an
application with an unknown platform permission, which removes its routes and
catalog entry from those processes. Registry readers in this release and newer
drop unknown permission IDs without granting them and keep the application
registered; that rule cannot change the behavior of older releases.

Applications that perform reader checks declare `resources:readers` in their
platform permissions and need an app key (or legacy `CLOUD_APP_CREDENTIAL`) plus
`CLOUD_CORE_INTERNAL_ORIGIN`. Without a key, Core automatically delivers an
app-bound `identity:invoke` workload credential; host-run apps may provision
an explicit legacy override.
There is no separate operator approval toggle. Core checks the live registry
permission and uses Valkey for the shared 1,501-request/minute app budget.
An unavailable registry or limiter fails closed. Providers need the existing
Core invocation keys and shared credential database. Core setup extends the
capability execution history to record app callers.

Verify startup registration and a generated reader check through Core;
process health alone does not prove admission. Missing setup is reported
separately from an empty readability subset; transient failures throw for
consumer retries. This slice supplies the platform contract; applications
must adopt the role and views before they become discussion providers.
See [App-to-app reader checks](/en/docs/platform/app-to-app-queries).

## Upgrade pasted resource link recognition

Core now serves authenticated, read-only `POST /api/resources/resolve`.
Applications can publish optional top-level `resourcePages` in their capability
manifest. Older Core versions ignore these pages and keep existing Types and
readers; upgrade Core to recognize application URLs. Apps without page
declarations still support their resource permalinks through a reader.

Browser recognition compares absolute links with the canonical origin from
`app.url`, supplied in `Layout` shell data. Configure that setting for absolute
pasted links; root-relative links work without it. No additional service or
secret is required. See [Resource copy and paste](/en/docs/platform/resource-references#recognize-a-pasted-cloud-link).

## Upgrade notification channel exclusions

Core's startup migration adds `excluded_channels` (default `[]`) and
`excluded_reason` (default `null`) to the notification catalog. Apply it before
starting updated applications. Catalog registration retries while the new
columns are missing. No new service or configuration is required.

An application's excluded channels override older saved preferences for new
sends; existing queued deliveries are unchanged. See
[User preferences](/en/docs/platform/notifications#user-preferences) for the
application contract.

## Upgrade personal Linux group retirement

This security fix changes account deletion: the account and its personal Linux
group now retire atomically. For application authors, a `RESTRICT` or `NO ACTION`
foreign key referencing that group blocks the entire account deletion and rolls
it back. Use `ON DELETE CASCADE` for dependent grants or memberships that must
retire with the group. Review other references deliberately before upgrading;
see [Personal Linux groups](/en/docs/operations/linux-identities#personal-linux-groups).

Apply Core's migration before starting updated applications: shared group
queries now require `auth.personal_groups`. Production Compose only orders
OAuth after Core, so a plain parallel `up` does not enforce this upgrade order.
In a maintenance window, stop the existing application services, set the new
release tag and start Core alone:

```bash
docker compose -f compose.prod.yml up -d --wait app-core
```

Use the same environment and infrastructure overlay files as your normal
deployment. Check Core's migration logs and health before starting the rest of
the release with your normal Compose command. Keep old application processes
stopped during this step. This sequence also applies to a fresh installation.
The background historical scan is not a Core health prerequisite.

After Core is ready, operators must review `auth.personal_group_review` and
resolve orphaned groups through the normal Accounts group deletion path.
Referenced or uncertain historical groups remain usable until resolved;
upgrading alone does not remove their authority. Follow
[Review historical groups after upgrading](/en/docs/operations/linux-identities#review-historical-groups-after-upgrading).

## Enable numeric workflow conditions

Upgrade every application that compiles or executes workflows before publishing
definitions using `greaterThan`, `lessThan`, `atLeast`, or `atMost`. Older
workers do not understand these operators. Mail also adds reply text length,
attachment count, bulk-message classification, and conversation message count
for new run snapshots. No schema migration or new configuration is required.
See [workflow conditions](/en/docs/automation/author-and-publish-workflows#compare-values-in-conditions)
for the field semantics.

## Retire old Mail rules before upgrading

Export definitions and back up run history before deploying the cut release.
Stop old admission, timers and backfills, then drain or reconcile provider
effects on the old release. Mail refuses startup while legacy effects remain
unresolved. Automatic replies are removed without replacement. Rebuild supported
rules as reviewed mailbox Code with Gustav; activation is explicit. Follow the
[Mail cutover guide](/en/docs/operations/mail-automation-upgrade).

## Size Mail for large messages

Each Mail process loads message bodies and extracts attachment text within one
processing budget of **256 MiB**. Mail estimates the memory of each message or
attachment from its size before it starts. Work waits in arrival order until it
fits. A message or attachment larger than the budget runs alone. Mail never
skips a message because of the budget. Large messages can take longer to
appear, and the server answers pages and API requests while they wait. A body
that Code or a person opens waits in the same order as background work,
so it can take longer to load while large messages are processed.

The budget comes on top of the process's own memory. A running Mail process
uses about 350–450 MiB. One large message can need more than the budget on
its own: about six times its size plus forty times the size of its HTML part.
A 40 MiB message with 6 MiB of HTML needs about 500 MiB.

Give Mail a container memory limit of at least **1.5 GiB**. With 1 GiB, a
burst of large messages can still exceed the limit, and the container is
killed and restarted.

While the only Mail replica restarts, Mail pages and API requests return
**503 Service Unavailable** until it is ready again. Where availability matters, run at
least **two Mail replicas** from the release that contains the registry fix
for [#1561](https://github.com/k2b-dev/cloud/issues/1561) and the Mail memory
bound from [#1571](https://github.com/k2b-dev/cloud/pull/1571), each with the
memory limit above. The number of replicas is your decision; see
[Scaling and shutdown](/en/docs/operations/scaling-and-shutdown#what-scales-horizontally-what-must-stay-single-and-why).

## Prepare for browser confirmation of new access

Deploy updated Core and OAuth together: start Core first, then OAuth, as in
[Start the new release and verify it](#start-the-new-release-and-verify-it).
OAuth adds the database columns that Core reads for the confirmation, so new
OAuth sign-ins fail until updated OAuth has started. New OAuth refresh families
require confirmation from a browser sign-in in the last ten minutes, or a terminal
Cloud Login approval bound to the exact grant. Existing refresh rotation keeps
working without another browser sign-in. The browser flow of `cld login` always
shows consent.
Ensure the normal browser sign-in methods remain available for confirmation.

People must create personal API keys and passkeys in the browser. Automation
that created personal API keys using OAuth tokens or API keys now receives
`403 BROWSER_SIGN_IN_REQUIRED`; create those keys in `/me/security` instead.
An older browser sign-in receives `403 REAUTHENTICATE` and requires signing in
again. Resource and standalone service-account keys are unchanged.
SSH public key changes of FreeIPA accounts follow the same rule: OAuth tokens,
personal API keys and the Cloud app receive `403` for them, and
`cld account ssh-keys add` and `remove` point to the profile page. Personal API
keys can no longer extend their account.

New browser-confirmed OAuth access sends a **New access** notice with email and
browser delivery recommended. Keep the installation timezone and outgoing mail
configured. Failed notice preparation is retried by Core maintenance in batches
of at most 100 families; a notice failure does not fail a completed sign-in.
See [the migration steps](/en/docs/reference/deprecations-and-migrations#confirm-new-personal-access-in-a-browser).

## Upgrade Core and Action callers before applications use typed Action reviews

Applications built with this release may declare Action policies and return
per-call reviews or receipts. Upgrade Core and every application that calls
Actions, including Assistant, to this release or newer first.
Older versions still discover the Actions through derived approval metadata,
but reject the new response shapes. Existing apps need no migration in this
release. See [Action contract migration](/en/docs/platform/capabilities#migrate-an-application).

Spaces now uses typed reviews for task and event creation, task updates, and
resource linking. Upgrade Action callers before Spaces. Plain calls can be
authorized for background work; template use and assignee changes still ask.

## Enable addresses and places

Core's [geo Queries](/en/docs/platform/places-and-maps) need outbound HTTPS to
`api-eu.geoapify.com`. Enter the Geoapify key in
**Administration → Places and maps**. Core checks it with one provider lookup
before storing it as the secret `geo.api_key`. There is no endpoint setting or
new environment variable.
Choose `geo.plan`, then review the installation-wide monthly credit budget and
request rate. Address autocomplete can be called anonymously only through
`CLOUD_CORE_INTERNAL_ORIGIN`; keep Core private behind the gateway.
Core creates its durable geo ledger during startup migrations.
Routing shares these settings and counters. Core atomically reserves its full
provider chain using straight-line distance times a fixed detour factor of 2.0.
Unknown address coordinates need a maximum-distance reservation; choosing
coordinates from autocomplete first reduces that estimate. Known cost overruns
are debited beyond the reservation and stop later paid steps without automatic
retry. The administration page and audit log expose overruns.
This is a **technical refinement of the hard budget limit**: Cloud reserves
conservatively before every call; Geoapify does not guarantee a cap on its side.
Review [routing accounting](/en/docs/platform/places-and-maps#reserve-estimated-routing-costs)
before selecting budgets for long routes or optimized tours.

Search text, addresses, coordinates, categories, and route corridor geometry
leave the installation for Geoapify when a cache miss is admitted. In the
Assistant, the AI provider also sees the person's question and tool results.
The key travels only in the outbound `x-api-key` header. Caller cookies and
credentials are not forwarded to Geoapify.

The operator must establish a legal basis and assess the required processor
agreement with KEPTAGO LTD. A signed agreement is available on request.
Geoapify permits the Free plan in production only “with some limitations”;
check the applicable terms and clarify those limits with the provider.
Keep the required attribution with saved results and near displayed lists.

Without a key, paid Queries return `GEO_NOT_CONFIGURED`. Without healthy
Valkey admission, paid calls are refused with `GEO_BUSY`; there is no
unlimited fallback. Availability checks remain free. Cache failures alone do
not fail a request that admission accepts.

Assistant maps open as a map dialog from a still tile in the chat. Their
**Save as Notebook** action and the browser route
`GET /api/ai/conversations/:conversationId/maps/:mapId/export` behind it are
removed. Maps saved to notes earlier stay in those notes and keep showing.

## Prepare application connection bootstrap

Core and Gateway keep their infrastructure environment configuration. Every
Core replica must start with the same database, Valkey, NATS, namespace,
replica count and `APP_SECRET` values, including optional rotation values and
NATS credentials/CA **file contents**. Core reads the NATS files once at
platform startup; replacing them requires a rolling restart of Core and its
application clients. Bootstrap does not reload existing connections.

Give an application its enrolled `CLOUD_APP_KEY` or readable
`CLOUD_APP_KEY_FILE`, plus `CLOUD_CORE_INTERNAL_ORIGIN` pointing directly to
Core. The gateway blocks `/_internal/*`. Across hosts, require HTTPS with
server verification: bootstrap responses contain installation credentials.
For a private CA, provide `NODE_EXTRA_CA_CERTS` before the first fetch, through
the image or deployment. Never disable certificate verification. A TLS/CA
failure follows the bounded network retry policy, so inspect the CA deployment
when bootstrap repeatedly reports transient failures.

A Kubernetes Secret can mount the private key as a file; the application
process must be able to read it. Core and Gateway refuse app keys. No init
container or Kubernetes API access is required. Size Kubernetes startup probes
to cover **bootstrap (up to five minutes), NATS connection startup (up to five
minutes), and application setup**, plus the deployment's scheduling margin.
While bootstrap waits, there is no HTTP listener or readiness response. A
permanent credential/protocol failure exits immediately; an exhausted network
budget exits so the container restart policy can retry.

Cloud no longer rewrites an application's `DATABASE_URL` to add
`application_name`. The platform clients (`sql` and `createSql()` from
`@k2b/cloud`) still name their connections `cloud:<app-id>` unless the URL sets
an operator name or startup options. An application that still uses Bun-global
clients shows no Cloud application name in `pg_stat_activity`.

**Key-only production operation is supported.** Built-in applications use the
platform connection handles. Upgrade Core and Gateway with their existing
infrastructure environment first, enroll application keys with explicit grants,
then adopt the key-file templates and recreate applications. Complete the strict
status, signed probes and legacy-use observation before retiring old credentials.
Follow [the upgrade steps](/en/docs/operations/app-key-upgrade). See
[Runtime configuration](/en/docs/operations/runtime-configuration#bootstrap-application-connections-from-core)
and [App keys](/en/docs/operations/app-keys#use-the-key-at-start).

## Treat the gateway as a trusted platform service

Like application services, Core and the gateway hold the installation's
infrastructure credentials in their environment. The gateway needs `DATABASE_URL` and `APP_SECRET` to read
and decrypt the storage settings for `/public/storage`, `REDIS_URL` to enforce
its request budgets, and NATS access for discovery and telemetry. It reads
only the storage configuration and the public-storage rate-limit setting for
that delivery path. These narrow reads do not restrict what its credentials
can access.

The gateway shares the installation database role and encryption secret.
A gateway compromise is an installation compromise, as with Core: an attacker
can access the shared database and decrypt settings and credentials. Cloud
does not isolate applications with separate database roles or infrastructure
credentials. Install only trusted applications and protect the gateway host,
container environment and private service network accordingly.

Keep Core's identity key-encryption keys and the Core/OAuth broker secret out
of the gateway. Their absence does not make it a separate trust boundary.
See [runtime configuration](/en/docs/operations/runtime-configuration#set-infrastructure-variables).

## Preserve the browser mutation origin

All Cloud applications require an `Origin` exactly equal to the public origin
of the stored `app.url` setting for cookie-bearing `POST`, `PUT`, `PATCH` and
`DELETE` requests and cookie-authenticated WebSocket upgrades. Preserve `Origin`
and `Sec-Fetch-Site` through the reverse proxy and gateway. Foreign and same-site sibling origins are
rejected with `403 INVALID_ORIGIN` for HTTP mutations, including logout and SSR
form actions. A missing or `null` Origin passes only with `Sec-Fetch-Site:
same-origin`, which a page with `Referrer-Policy: no-referrer` sends with its
own form posts; without either header the request is rejected. Refused WebSocket upgrades lose session authority; live sockets
close with `1008 forbidden_origin` to stop reconnecting.
Do not replace these headers with the proxy's or upstream service's address.

When upgrading, check `app.url` against the address people use. Scripts that
mutate state with session cookies must send that canonical Origin; prefer an
explicit Bearer credential for integrations. WOPI, OAuth protocol endpoints,
signed app-approval commands, token-bound shares, webhooks and ingest retain
their own credential checks. Their declared sessionless paths cannot gain
session authority from an attached Cloud cookie. See [Route policies](/en/docs/identity/route-policies#send-browser-mutations-from-the-cloud-origin)
for the application contract.

Application authors must run their own state-changing Cloud cookie routes through
`app.start()` too. A separate HTTP server needs the same exact Origin check
against the public Cloud origin before authenticating cookies or reading the
body. Pages on another origin cannot mutate Cloud state with Cloud session
cookies. Keep cookie-authenticated actions on the Cloud origin. For requests
from a cross-origin embed, use a protocol with its own credential and narrowly
declared `sessionlessRoutes`; those routes receive no Cloud session authority. Adding a
CORS allowance or an `access.publicRoutes` entry does not exempt a cookie route.

OAuth clients navigating to `/oauth/logout` now show a confirmation before the
browser signs out. Cloud server capability and sync-operations transports set
the canonical Origin when forwarding a session to Core; the originating
application has already applied the same mandatory ingress check.

## Embed Cloud pages only in Cloud

The gateway gives every HTML response that states no framing policy of its own
`Content-Security-Policy: frame-ancestors 'self'` and
`X-Frame-Options: SAMEORIGIN`. Only pages of the same origin can show a Cloud
page in a frame, such as the side panel. Pages that already forbid all framing
keep their stricter policy.

After upgrading the gateway, a site on another origin, such as an intranet
portal, can no longer show Cloud pages in a frame; link to them instead. The
same default applies to pages on app domains unless the app sets its own
`frame-ancestors` directive. Pass both headers through the reverse proxy
unchanged; do not remove or replace them.

## Allow inline scripts in a Content Security Policy

Cloud pages set no `script-src` or `style-src` policy. If the reverse proxy
adds a Content Security Policy, keep `'unsafe-inline'` in `script-src` and in
`style-src`. Do not put hashes or a nonce in `script-src`: with either, the
browser ignores `'unsafe-inline'` and blocks the island loader, so no page
becomes interactive. Cloud pages have no nonce; only the gateway's maintenance
page uses one.

Allow `data:` in `font-src` too. The icon stylesheet contains a small font that
keeps the place of an icon empty while its file loads. Without it, a browser can
show a letter there for that moment.

Every Cloud page runs these inline scripts:

| Script | Place | Purpose | Content |
| --- | --- | --- | --- |
| First styles | Head, first visit only | Unpacks the small styles of the page, and hides the page while it arrives. | Changes per page and per release |
| Font fallback | Head | Uses the fallback fonts when the Onest font loads too late. | Same on every page of a release |
| Theme bootstrap | Head | Sets light or dark before the first paint and writes the `color-scheme` cookie. | Same on every page of a release |
| Keyboard platform | Head | Marks Apple keyboards, so shortcuts show ⌘. | Same on every page of a release |
| Popup properties | Head | Registers the custom properties of popups and drawers before the first paint. | Same on every page of a release |
| Typed input | Start of the body | Records the fields a person types into before the islands start. | Same on every page of a release |
| Page shown | End of the body, first visit only | Shows the page once its visible part has arrived. | Same on every page of a release |
| Island loader | End of the page, module script | Loads the code of the islands on the page. | Changes per page and per release |
| Complete styles | End of the page, first visit only | Puts the data of the islands in its place, loads the complete stylesheets, and then starts the island loader. | Changes per page and per release |

See [Know what a first visit loads](/en/docs/operations/build-and-deploy#know-what-a-first-visit-loads).
A hash list cannot allow the scripts that change per page. The island loader,
for example, names the release and the islands of each page. Script elements of type
`application/json` hold page data; browsers do not run them, and a policy does
not affect them. Pages also use `<style>` elements and `style` attributes,
which `style-src` must allow.

To check a policy, open a few Cloud pages, such as Mail and the settings. The
browser console must show no Content Security Policy violation, and menus must
open.

## Prepare the common infrastructure

See [Prepare the common infrastructure](/en/docs/operations/deployment-infrastructure#prepare-the-common-infrastructure).

### File previews

See [File previews](/en/docs/operations/deployment-infrastructure#file-previews).

### Reserve JetStream storage

See [Reserve JetStream storage](/en/docs/operations/deployment-infrastructure#reserve-jetstream-storage).

## Pass client addresses through the reverse proxy

See [Pass client addresses through the reverse proxy](/en/docs/operations/deployment-infrastructure#pass-client-addresses-through-the-reverse-proxy).

## Assign configuration to the correct service

See [Assign configuration to the correct service](/en/docs/operations/deployment-infrastructure#assign-configuration-to-the-correct-service).

### Assistant execution host

See [Assistant execution host](/en/docs/operations/deployment-infrastructure#assistant-execution-host).

## Select applications and feature dependencies

See [Select applications and feature dependencies](/en/docs/operations/deployment-services#select-applications-and-feature-dependencies).

### Platform and operations

See [Platform and operations](/en/docs/operations/deployment-services#platform-and-operations).

### Work applications

See [Work applications](/en/docs/operations/deployment-services#work-applications).

### Directory and utility applications

See [Directory and utility applications](/en/docs/operations/deployment-services#directory-and-utility-applications).

## Configure optional services before testing their features

See [Configure optional services before testing their features](/en/docs/operations/deployment-services#configure-optional-services-before-testing-their-features).

### PDF page operations

See [PDF page operations](/en/docs/operations/deployment-services#pdf-page-operations).

### Keep Gotenberg offline

See [Keep Gotenberg offline](/en/docs/operations/deployment-services#keep-gotenberg-offline).

## Bring up a fresh installation

1. Select apps and optional features. Generate a private temporary
   `ADMIN_LOGIN_TOKEN` and supply it only to Core. Production has no default
   token and a fresh database has no normal administrator account.
2. Generate and store the independent deployment secrets. Set the public
   origin, private service addresses, database, Valkey and NATS connections. Give
   only Core the identity KEK. OAuth will need its enrolled app key or the
   matching legacy broker secret before starting.
3. Start and check persistent infrastructure. Start Core and wait for schema
   setup, identity initialization and readiness before starting dependent
   apps. Start the gateway with private app reachability and keep public
   access restricted during setup.
4. Create the application keys, then start the selected apps.
   `compose.prod.yml` mounts one key file per application, so the keys must
   exist first. Sign in as described in step 5 and follow
   [Create the first application keys](/en/docs/operations/app-key-upgrade#create-the-first-application-keys).
   OAuth checks Core at startup. Enroll its app key
   before starting it, or keep the legacy broker secret for this release.
   The development and production Compose files
   wait for Core's readiness healthcheck before starting OAuth.
   For mandate-backed background integrations,
   configure the owning app key, or provision a legacy `identity:invoke` credential using
   [Background mandates](/en/docs/identity/background-mandates), inject it only
   into that app, and recreate that app's container to apply environment changes.
5. Open `/auth/login?method=admin` at the public origin and enter the temporary
   admin token. Review and accept the displayed legal documents to finish
   first sign-in. Configure a normal administrator account or FreeIPA administrator
   group mapping, then verify that sign-in in a separate session. Remove
   `ADMIN_LOGIN_TOKEN` from Core and recreate Core before normal operation.
   Configure optional services through administration using their internal
   addresses, not `localhost` from another container. FreeIPA and Files do not
   import environment values.
6. Verify the selected rows' functional checks before exposing normal traffic.
   Confirm health, authorization, durable writes, and any required background
   operation separately.

## Provide ClickHouse for Pulse

See [Provide ClickHouse for Pulse](/en/docs/operations/deployment-services#provide-clickhouse-for-pulse).

## Verify readiness and upgrades

See [Verify readiness and upgrades](/en/docs/operations/deployment-readiness#verify-readiness-and-upgrades).

### Start replicas of one application together

See [Start replicas of one application together](/en/docs/operations/deployment-readiness#start-replicas-of-one-application-together).

### Pulse agent telemetry actions

See [Pulse agent telemetry actions](/en/docs/operations/deployment-readiness#pulse-agent-telemetry-actions).

### Prepare Pulse's new data store

See [Prepare Pulse's new data store](/en/docs/operations/deployment-readiness#prepare-pulses-new-data-store).

### Draft messages through the messageDrafts role

See [Draft messages through the messageDrafts role](/en/docs/operations/deployment-readiness#draft-messages-through-the-messagedrafts-role).

### Discover calendar sources

See [Discover calendar sources](/en/docs/operations/deployment-readiness#discover-calendar-sources).

### Enable Code access to Spaces

See [Enable Code access to Spaces](/en/docs/operations/deployment-readiness#enable-code-access-to-spaces).

### Upgrade Spaces task writes

See [Upgrade Spaces task writes](/en/docs/operations/deployment-readiness#upgrade-spaces-task-writes).

### Upgrade Spaces task deadlines

See [Upgrade Spaces task deadlines](/en/docs/operations/deployment-readiness#upgrade-spaces-task-deadlines).

### Upgrade Spaces item templates

See [Upgrade Spaces item templates](/en/docs/operations/deployment-readiness#upgrade-spaces-item-templates).

### Upgrade Spaces user claims and assignments

See [Upgrade Spaces user claims and assignments](/en/docs/operations/deployment-readiness#upgrade-spaces-user-claims-and-assignments).

### Upgrade Mail to several assignees

See [Upgrade Mail to several assignees](/en/docs/operations/deployment-readiness#upgrade-mail-to-several-assignees).

### Mail attachment thumbnails

See [Mail attachment thumbnails](/en/docs/operations/deployment-readiness#mail-attachment-thumbnails).

### Mail draft signatures

See [Mail draft signatures](/en/docs/operations/deployment-readiness#mail-draft-signatures).

### Mail reply drafts and suggestions

See [Mail reply drafts and suggestions](/en/docs/operations/deployment-readiness#mail-reply-drafts-and-suggestions).

### Mail mailbox logos

See [Mail mailbox logos](/en/docs/operations/deployment-readiness#mail-mailbox-logos).

### Mail attachment checksums in message details

See [Mail attachment checksums in message details](/en/docs/operations/deployment-readiness#mail-attachment-checksums-in-message-details).

### Mail workspace count cache

See [Mail workspace count cache](/en/docs/operations/deployment-readiness#mail-workspace-count-cache).

### Mail storage for kept conversations

See [Mail storage for kept conversations](/en/docs/operations/deployment-readiness#mail-storage-for-kept-conversations).

### Queue Mail sender verification behind provider work

See [Queue Mail sender verification behind provider work](/en/docs/operations/deployment-readiness#queue-mail-sender-verification-behind-provider-work).

### Index Mail's provider-message lookups

See [Index Mail's provider-message lookups](/en/docs/operations/deployment-readiness#index-mails-provider-message-lookups).

### Index Mail's per-message command lookups

See [Index Mail's per-message command lookups](/en/docs/operations/deployment-readiness#index-mails-per-message-command-lookups).

### Update Assistant approvals for chats and websites

See [Update Assistant approvals for chats and websites](/en/docs/operations/deployment-readiness#update-assistant-approvals-for-chats-and-websites).

### Store complete Action review content

See [Store complete Action review content](/en/docs/operations/deployment-readiness#store-complete-action-review-content).

### Record approvals as platform requests

See [Record approvals as platform requests](/en/docs/operations/deployment-readiness#record-approvals-as-platform-requests).

### Decide pending approvals in Cloud

See [Decide pending approvals in Cloud](/en/docs/operations/deployment-readiness#decide-pending-approvals-in-cloud).

### Approve Actions in Cloud Login

See [Approve Actions in Cloud Login](/en/docs/operations/deployment-readiness#approve-actions-in-cloud-login).

### End approvals when a device is revoked or the person signs out everywhere

See [End approvals when a device is revoked or the person signs out everywhere](/en/docs/operations/deployment-readiness#end-approvals-when-a-device-is-revoked-or-the-person-signs-out-everywhere).

### Reuse Agent Skills folders

See [Reuse Agent Skills folders](/en/docs/operations/deployment-readiness#reuse-agent-skills-folders).

### Run Assistant in editors

See [Run Assistant in editors](/en/docs/operations/deployment-readiness#run-assistant-in-editors).

### Update browser notifications for grouping and badges

See [Update browser notifications for grouping and badges](/en/docs/operations/deployment-readiness#update-browser-notifications-for-grouping-and-badges).

### Update browser notifications for previews

See [Update browser notifications for previews](/en/docs/operations/deployment-readiness#update-browser-notifications-for-previews).

### Show app badges in the rail and app grid

See [Show app badges in the rail and app grid](/en/docs/operations/deployment-readiness#show-app-badges-in-the-rail-and-app-grid).

### Show app badges in the phone's app menu

See [Show app badges in the phone's app menu](/en/docs/operations/deployment-readiness#show-app-badges-in-the-phones-app-menu).

### Let widgets declare settings

See [Let widgets declare settings](/en/docs/operations/deployment-readiness#let-widgets-declare-settings).

### Upgrade the dashboard to one board

See [Upgrade the dashboard to one board](/en/docs/operations/deployment-readiness#upgrade-the-dashboard-to-one-board).

### Render dashboard widgets on the server

See [Render dashboard widgets on the server](/en/docs/operations/deployment-readiness#render-dashboard-widgets-on-the-server).

### Show the start page's new widget kinds

See [Show the start page's new widget kinds](/en/docs/operations/deployment-readiness#show-the-start-pages-new-widget-kinds).

### Hold back browser notifications during quiet time

See [Hold back browser notifications during quiet time](/en/docs/operations/deployment-readiness#hold-back-browser-notifications-during-quiet-time).

### Enable resource permalinks

See [Enable resource permalinks](/en/docs/operations/deployment-readiness#enable-resource-permalinks).

### Draw the widget kinds in capability views

See [Draw the widget kinds in capability views](/en/docs/operations/deployment-readiness#draw-the-widget-kinds-in-capability-views).

### Bound and expire workflow events

See [Bound and expire workflow events](/en/docs/operations/deployment-readiness#bound-and-expire-workflow-events).

### Retained routine archive

See [Retained routine archive](/en/docs/operations/deployment-readiness#retained-routine-archive).

### Assistant approval choices

See [Assistant approval choices](/en/docs/operations/deployment-readiness#assistant-approval-choices).

### Retired routine history

See [Retired routine history](/en/docs/operations/deployment-readiness#retired-routine-history).

### Approve OAuth sign-ins in Cloud Login

See [Approve OAuth sign-ins in Cloud Login](/en/docs/operations/deployment-readiness#approve-oauth-sign-ins-in-cloud-login).

### End OAuth sign-ins sooner

See [End OAuth sign-ins sooner](/en/docs/operations/deployment-readiness#end-oauth-sign-ins-sooner).

### Upgrade Contacts from before short IDs

See [Upgrade Contacts from before short IDs](/en/docs/operations/deployment-readiness#upgrade-contacts-from-before-short-ids).

### Discover Commands from navigation apps

See [Discover Commands from navigation apps](/en/docs/operations/deployment-readiness#discover-commands-from-navigation-apps).

### Index the messages people sent for Recent

See [Index the messages people sent for Recent](/en/docs/operations/deployment-readiness#index-the-messages-people-sent-for-recent).

## Coordinate an existing installation's identity upgrade

See [Coordinate an existing installation's identity upgrade](/en/docs/operations/deployment-upgrades#coordinate-an-existing-installations-identity-upgrade).

### Prepare before stopping services

See [Prepare before stopping services](/en/docs/operations/deployment-upgrades#prepare-before-stopping-services).

### Start the new release and verify it

See [Start the new release and verify it](/en/docs/operations/deployment-upgrades#start-the-new-release-and-verify-it).

## Enable nested capability Queries

See [Enable nested capability Queries](/en/docs/operations/deployment-upgrades#enable-nested-capability-queries).

## Upgrade from Sync v5

See [Upgrade from Sync v5](/en/docs/operations/deployment-upgrades#upgrade-from-sync-v5).

## Upgrade from Sync 6.2.0

See [Upgrade from Sync 6.2.0](/en/docs/operations/deployment-upgrades#upgrade-from-sync-620).

## Exact Notebook source appends

See [Exact Notebook source appends](/en/docs/operations/deployment-upgrades#exact-notebook-source-appends).

## Optional BM25 search ranking

See [Optional BM25 search ranking](/en/docs/operations/deployment-upgrades#optional-bm25-search-ranking).

### Keep the library loaded while BM25 indexes exist

See [Keep the library loaded while BM25 indexes exist](/en/docs/operations/deployment-upgrades#keep-the-library-loaded-while-bm25-indexes-exist).

#### Recover a server without the library

See [Recover a server without the library](/en/docs/operations/deployment-upgrades#recover-a-server-without-the-library).

#### Return to native search

See [Return to native search](/en/docs/operations/deployment-upgrades#return-to-native-search).

#### Restore a backup without the library

See [Restore a backup without the library](/en/docs/operations/deployment-upgrades#restore-a-backup-without-the-library).

### Files capability downloads

See [Files capability downloads](/en/docs/operations/deployment-upgrades#files-capability-downloads).

## Upgrade Filegate to 7.1.0

See [Upgrade Filegate to 7.1.0](/en/docs/operations/deployment-upgrades#upgrade-filegate-to-710).

## Optional Mail search ranking

See [Optional Mail search ranking](/en/docs/operations/deployment-upgrades#optional-mail-search-ranking).

### Browser map images in PDF

See [Browser map images in PDF](/en/docs/operations/deployment-upgrades#browser-map-images-in-pdf).

### Assistant saved maps

See [Assistant saved maps](/en/docs/operations/deployment-upgrades#assistant-saved-maps).

### Named place searches

See [Named place searches](/en/docs/operations/deployment-upgrades#named-place-searches).

### Administrative Cloud app pairing

See [Administrative Cloud app pairing](/en/docs/operations/deployment-upgrades#administrative-cloud-app-pairing).

## Capability content provenance after the upgrade

See [Capability content provenance after the upgrade](/en/docs/operations/deployment-upgrades#capability-content-provenance-after-the-upgrade).

## Chat posting Action after the upgrade

See [Chat posting Action after the upgrade](/en/docs/operations/deployment-upgrades#chat-posting-action-after-the-upgrade).

## Enroll an application before its first start

An administrator can register Ed25519 public keys for stopped and third-party
apps through `cld admin apps keys` or Core’s administrator API. Enrollment uses
the same app-bound service account as workload credentials. Keep the current
runtime configuration when enrolling; see [App keys](/en/docs/operations/app-keys)
for the supported commands and recovery steps.

### Cloud app static assets

Rebuild applications to let the Cloud app retain their versioned static files.
`defineApp()` supplies an internal build catalog at `/_internal/pwa-assets`; the
Cloud app reads it directly from registered Core, shell, and part services. No
new gateway route or operator setting is needed. Deploy the complete `_ssr` and
`public` output beside the server bundle as before. The catalog hashes the final
uncompressed files, including any build rewrites.

The network-served worker pins the active catalogs and verifies SHA-256 on every
cache read. An app whose catalog does not answer is left out until the next worker
update; its files then load from the network. Worker updates remove entries absent from those builds. Static cache
storage is limited to 16 MiB; storage denial or eviction falls back to the network.
Pages and API responses remain network-only. See
[Offline and updates](/en/docs/frontend/mobile-app-pages#offline-and-updates).

## Code-version role approvals

Core adds the Code-version request kind and Cloud-admin recipient to the
existing approvals table on startup. Existing Action requests, pending chat
actions and remembered choices retain their data and recipient semantics.
There is no separate Assistant migration for this change.

Start the upgraded Core before a version service creates Code approval
requests. Every Core process that handles decisions must install the version
owner's transactional handler. A missing handler leaves the request pending
and answers its decision with `503`; install the handler and retry. This does
not block personal Action approvals. See
[Code-version approvals](/en/docs/identity/approvals#code-version-approvals)
for the service contract and device limits.

## Code owner deletion

Core must migrate the platform events outbox before applications use
`codeOwnerDeleted`. Keep Core running to drain owner-deletion reports and
durable Code account cleanup. Cleanup waits for the activation worker and
owner reports to drain, then deletes the account and its normal shares through
existing foreign keys. Failed deletion remains visible in the administrator
cleanup read model. Do not erase pending jobs manually. See [Code lifecycle](/en/docs/platform/code-lifecycle).

## Collaboration room access events

Shared text rooms check access at connect/join and reconnect. They no longer
periodically query permissions. Complete the Core rollout, including its room-access migration and live
outbox delivery, before applications adopt event-only rooms. Notebooks refuses
startup until the scoped Core source function is installed. Deferred rows
use the existing retry gate so older dispatchers also respect their due time;
current dispatchers bound long deadline timers to the runtime timer range. Keep Core and
application live delivery healthy: revocations, locks and expiry deadlines
reach open connections through these existing retained topics. See
[Shared text documents](/en/docs/data/shared-text-documents#check-access-at-connect-or-join-revoke-through-events)
for the event sources and application adapter contract.

Core writes a heartbeat to its live topic when it starts and every 20 seconds
through its outbox: one statement per Core replica. While a heartbeat waits in
the outbox, also when delivery stops, a replica adds no other, so at most one
per Core replica waits. A process that hears nothing on that topic for 45 to 50
seconds (each process picks its own limit, so replicas do not check at the same
moment) checks every open connection again against the database and starts its
follower again; sockets of ended sessions close, the others stay open. Upgrade
Core before the applications. An application whose Core does not write the
heartbeat yet checks its open connections every 45 to 50 seconds until Core
runs the same release. No setting or migration is required.

Core's outbox holds one future expiry event per account/session and one idle
event per shared-workstation session; renewal replaces the deadline. Future
rows are not delivery backlog until due. No new environment setting or bus is
required. Notebooks keeps its wire protocol, topic declarations and snapshot
job IDs. Shared-text admission adds the Sync mutex `<log.id>:admission`
with a 10-second lease and a 5-second admission budget; all nodes must use
this admission owner before enabling freeze. Snapshot flushes add the Sync mutex `<log.id>:snapshot-writer` with
a 120-second renewable lease; existing atomic snapshot guards remain required
while older workers are present during a rollout.

Deploy Cloud's pinned Sync 7.2.0 with the room update; first follow the
[scheduler permissions and rollout steps](/en/docs/operations/nats-operations#upgrade-to-sync-720). It includes the 7.1.1 fix that prevents
an idle document consumer from reporting a false retention gap when another
document's safely persisted prefix is pruned. Join gaps still use the stored
snapshot coverage and adapter recovery contract.

Shared-text applications that use `room.freeze` must keep non-expiring,
reject-on-full document logs, declare a lifecycle byte budget and preserve
the separate lifecycle stream in backups. Lifecycle authority survives
pruning the document log, including its freeze and close markers.
A freeze expires after 60 seconds plus inter-node clock skew; synchronize
node clocks and finish durable publication within that lease. Known credential
expiry is also enforced by one local socket timeout, so Core downtime cannot
extend an already-known deadline. See the
[freeze contract](/en/docs/data/shared-text-documents#freeze-submit-thaw-or-close).
