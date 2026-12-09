---
title: Deployment requirements
navTitle: Deployment requirements
section: Operations
order: 1125
description: Choose Cloud applications and identify their infrastructure, secrets, feature dependencies, startup order, and verification checks.
tags: [deployment, dependencies, infrastructure, configuration, bootstrap]
updated: 2026-12-08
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
a rolling upgrade. An application on this `@k2b/cloud` that finds an older
Core in the registry, which does not declare `/public/v2.css`, keeps linking
that Core's `global.css`. That sheet has neither the v2 frame of a visitor page
nor its v2 footer, so such a page shows the v1 footer and brings its frame
inline; it stays usable until Core is upgraded. The centered card of a page
with `measure` is a rule of the same sheet: until Core serves it, such a page
spans the window. Nothing else changes: no environment variable, no external
service.
This fallback is removed once the oldest supported Core is the release that
serves `v2.css`.

## App-paid capabilities

Upgrade Core before deploying callers that use `appCaller()` or providers that
add `app` handlers. These calls require the enrolled Ed25519 app key and
`CLOUD_CORE_INTERNAL_ORIGIN`; a legacy workload token does not work.
Before declaring `geo:query`, upgrade any registry readers older than the
resource-reader release described below: those versions reject unknown
platform permissions. Built-in and third-party applications follow this same
upgrade order.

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

Every Cloud page runs these inline scripts:

| Script | Place | Purpose | Content |
| --- | --- | --- | --- |
| Font fallback | Head | Uses the fallback fonts when the Onest font loads too late. | Same on every page of a release |
| Theme bootstrap | Head | Sets light or dark before the first paint and writes the `color-scheme` cookie. | Same on every page of a release |
| Keyboard platform | Head | Marks Apple keyboards, so shortcuts show ⌘. | Same on every page of a release |
| Popup properties | Head | Registers the custom properties of popups and drawers before the first paint. | Same on every page of a release |
| Typed input | Start of the body | Records the fields a person types into before the islands start. | Same on every page of a release |
| Island loader | End of the page, module script | Loads the code of the islands on the page. | Changes per page and per release |

A hash list cannot allow the island loader, because its content names the
release and the islands of each page. Script elements of type
`application/json` hold page data; browsers do not run them, and a policy does
not affect them. Pages also use `<style>` elements and `style` attributes,
which `style-src` must allow.

To check a policy, open a few Cloud pages, such as Mail and the settings. The
browser console must show no Content Security Policy violation, and menus must
open.

## Prepare the common infrastructure

| Requirement | Used for | Operator responsibility |
| --- | --- | --- |
| `linux/amd64` hosts | Published Cloud container images | Before upgrading an ARM host, build from source or stay on an earlier ARM64 release; see [Container architectures](/en/docs/operations/build-and-deploy#container-architectures). |
| Bun application images | One independently running service per app | Pull the `vX.Y.Z` release images or pin the digests from the release's `release.json`; `sha-*` tags are main-branch builds for staging. Every image reports its `CLOUD_VERSION` through `/_cloud/ready` and the app registry; see [Build and deploy](/en/docs/operations/build-and-deploy#choose-an-image-tag). |
| PostgreSQL 15 to 17 (17 recommended) | Identity, encrypted settings, app records, files, audit and workflow state | Supply `DATABASE_URL`, persistent storage, backups, and permissions for the release's migrations. Built-in apps share the database; Core and OAuth require this explicitly. Transaction pooling (PgBouncer `pool_mode=transaction`) is supported: Cloud holds no session-level advisory locks; migrations coordinate through transaction-scoped locks, setup runs on one replica of an application at a time through a NATS lease, and runtime work uses NATS leases. The pull request gate tests on 17 and the nightly run on 15. Once optional BM25 ranking is enabled, every server that runs the database, including replicas, restore targets and upgraded clusters, must keep `pg_textsearch` preloaded; see [Keep the library loaded](#keep-the-library-loaded-while-bm25-indexes-exist). |
| NATS JetStream 2.14.3+ | Registry, coordination, durable jobs, schedules and live events | Supply `NATS_SERVERS` and one `SYNC_NAMESPACE` shared by the deployment. Use persistent storage on three nodes (default `SYNC_REPLICAS=3`) and `max_payload: 16MB` for notebook updates. The JetStream account must fit every stream's configured byte limit times its replicas; see [Reserve JetStream storage](#reserve-jetstream-storage) for the budget per application. Production can use mounted credentials and TLS through `NATS_CREDS_FILE` and `NATS_TLS_CA_FILE`; both are optional in `compose.prod.yml`. The supplied Compose wires one shared credentials path into every application service; per-application NATS credentials or a separate system credential need per-service overrides of that shared environment. |
| Valkey / Redis-compatible service | Rate limits, caches and short-lived authentication flows | Supply `REDIS_URL`. JWT browser sessions do not use Redis session storage. |
| Private service network | Gateway-to-app traffic, public-key retrieval and Core broker calls | Make each advertised app address reachable. Do not publish individual app, database or coordination ports. Protect cross-host traffic with authenticated TLS or an equivalent protected transport. |
| Public gateway and HTTPS origin | Browser/API entry, callbacks, secure cookies and WebSockets | Configure DNS, ingress/TLS and `app.url` (`APP_URL` can bootstrap it). Preserve streaming, WebSocket upgrades and the `Origin` header: application live sockets signed in with a session accept only the origin of `app.url`. Only the gateway receives public application traffic. On the Cloud host, the gateway streams HTML and JSON with Brotli or gzip according to `Accept-Encoding`; ingress compression of these responses is not needed. Pass `Content-Encoding` through and do not compress or buffer SSE or NDJSON streams. Proxies and ingress must pass responses with `Cache-Control: no-transform` through without compression or any other transformation. Never let a proxy or optimizer strip HTML comments from pages (for example mod_pagespeed `remove_comments`): server-rendered islands carry their data in them and show an error without it. Pass the `Sec-Fetch-Site` and `Sec-Fetch-Dest` request headers through unchanged; on the Cloud host, the gateway keeps cross-site requests and subresource loads uncompressed. Cookie-less app-domain requests without `Authorization` also compress text, JavaScript, XML and SVG, including cross-site visits. Browsers that send no Fetch Metadata headers, such as Safari before 16.4, receive uncompressed answers. After the upload finishes (immediately for bodyless requests), a JavaScript deadline gives the app 240 seconds to send response headers, then the gateway answers `504 upstream_timeout`. A reverse proxy in front of the gateway must allow the upload time plus at least 5 minutes for response headers. This deadline is separate from application idle timers and the coarse upstream response-body idle limit; see [Silent HTTP requests](/en/docs/operations/scaling-and-shutdown#diagnose-silent-http-requests). |
| Clock synchronization | JWT expiry and short-lived invocations | Synchronize all hosts; invocation clock-skew tolerance is two seconds. |
| Browser for diagrams | Mermaid diagrams in Notebooks and rendered Markdown | Users on Safari need Safari 17.4 or later (iOS and iPadOS 17.4 or later). Mermaid 12 targets ES2024 and is not transpiled for older browsers. |

The repository's `compose.yml` is **local development infrastructure**, not a
production storage or exposure policy. Its host-published ports, passwords,
floating helper-image tags and named volumes are development defaults.
`compose.prod.yml` supplies application services, not Postgres, Valkey,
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
[Restore a backup without the library](#restore-a-backup-without-the-library).

Releases up to 0.8.0 held session advisory locks, which a transaction pooler
leaves behind on its pooled backends and which then reject writes as
`operation_busy`. When upgrading such an installation, release them once by
running `SELECT pg_advisory_unlock_all()` on each affected backend, or restart
the pooler so that its server connections are recreated.

There is no universal CPU, memory, disk or database-connection sizing guarantee.
Size for your app set, data volume, replicas and workload, and verify headroom
with representative traffic before production exposure.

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
| Gateway (`gateway`) | Postgres, Valkey, NATS JetStream, `APP_SECRET` and private reachability to advertised app addresses | Upstream apps provide the routes. The gateway compresses HTML and JSON itself with Brotli or gzip according to `Accept-Encoding`, while preserving streaming. Ingress compression of these responses is not needed. Proxies and ingress must pass `Cache-Control: no-transform` responses through without compression or any other transformation. Ingress must pass `Content-Encoding` through, preserve WebSockets, and must not buffer or compress SSE or NDJSON streams, such as the `application/x-ndjson` lines of [universal search](/en/docs/platform/search#stream-results-as-applications-answer). Each process gets a random replica ID; the deprecated `GATEWAY_INSTANCE_ID` override is still honored this release. `gateway.trusted_proxies` names the reverse proxies allowed to set the client address; see [Pass client addresses through the reverse proxy](#pass-client-addresses-through-the-reverse-proxy). No independent signing secret. | Read `/health`, inspect registered routes, then request an actual app route through the public origin. |
| [Core](/en/apps/core) (`core`) | Postgres, Valkey, NATS JetStream, `APP_SECRET`, Core identity KEK; runs shared schema setup and starts identity maintenance | Runs AI workers and shared notifications. Optional SMTP, IMAP bounce polling, FreeIPA, AI providers, web push, Gotenberg and weather services are described below. `app.home_path` defaults to `/app/dashboard`: deploy Dashboard or choose an installed home route. | Sign in using the intended account provider; load the profile; verify session and invocation public-key endpoints. |
| [Gateway operations](/en/apps/gateway-ops) (`gateway-ops`) | Baseline; runs its operations lifecycle | Gateway snapshots and registered apps supply health/telemetry; outgoing health webhooks need reachable configured destinations. Optional metrics scraping uses `/metrics`. Settings include `gateway.health_check_schedule` and telemetry retention. | Open `/admin/apps` and `/admin/observability`; verify current app state and an observed request. |
| [Accounts](/en/apps/accounts) (`accounts`) | Baseline | Local accounts do not require FreeIPA. IPA users/groups require configured FreeIPA access; account emails use notifications as app `core` and require a [default outgoing mail sender profile](/en/docs/operations/outgoing-mail). | Read a local account and group; if IPA is enabled, verify directory connectivity and the intended group scope. |
| [OAuth](/en/apps/oauth) (`oauth`) | Baseline; same database as Core; direct Core origin and an enrolled `oauth` app key (or matching legacy broker secret). Readiness probes Core before OAuth migrations. | Register external clients with exact callbacks and access rules. OAuth needs no workload credential and never receives Core's KEK. | Fetch discovery, then complete a test authorization-code/PKCE flow and refresh a token. For headless CLI sign-in, also approve one `cld login --device` code at `/oauth/device` and, with Cloud Login approval enabled, one `cld login --user` request on a paired device. Discovery alone is insufficient. |
| [Proxy Auth](/en/apps/proxy-auth) (`proxy-auth`) | Baseline | Configure a proxy-auth client and the external reverse proxy's forward-auth/callback integration. This is not an OAuth-client requirement. | Check denied and permitted access to one test upstream through that reverse proxy. |
| [API Docs](/en/apps/api-docs) (`api-docs`) | Baseline | Registered applications must publish reachable OpenAPI endpoints to appear as usable sources. | Open `/app/api-docs`, select an installed app, and load its specification. |
| [Dashboard](/en/apps/dashboard) (`dashboard`) | Baseline | Selected widget-provider apps and Core's widget proxy; no fixed requirement to install every provider. | Open `/app/dashboard`; verify a selected provider's widget and its unavailable state when that provider is absent. |
| [Pulse](/en/apps/pulse) (`pulse`) | Baseline; included in development and production Compose; boots ready before ClickHouse setup | [Dedicated ClickHouse 26.9+](#provide-clickhouse-for-pulse) is required to use Pulse. A Cloud admin connects it under Administration → Pulse. Each base owns a database and read user. Ingestion requires configured sources, source-bound credentials and producers. The release workflow publishes the Pulse image. | Ingest a disposable batch through its source credential and inspect source health. |

### Work applications

| App ID | Startup requirements | Feature dependencies and configuration | Functional check |
| --- | --- | --- | --- |
| [Contacts](/en/apps/contacts) (`contacts`) | Baseline | No additional external service for contact books and records. Cross-app use requires whichever consumer/provider is selected. | Create and read a disposable contact in a test book; verify another account's access boundary. |
| [Files](/en/apps/filesv2) (`filesv2`) | Baseline; application-owned storage assignments | Filegate 7.1.0 with independent roots, backend token, a browser-reachable public origin outside Cloud cookie scope, and exact CORS origins. Personal and group Cloud storage requires local Linux identities; [machine storage](/en/docs/identity/files-machine-storage) uses independent ownership, explicit path grants and the existing Filegate service identity without Unix provisioning. FreeIPA requires valid POSIX identities and root `execution: true` with the explicitly configured Unix-execution daemon privileges. Set `managed: true` only for exclusive Filegate writers; keep it false with external writers. File references survive rename and move only on Filegate 7 roots with `index: true` and `managed: true`. Optional: Collabora Online 26.04 or later with its own browser-reachable address and TLS; Collabora must reach Cloud's public address (or the configured WOPI origin) and Cloud must reach Collabora. Several Collabora instances need sticky routing on `WOPISrc`. | Inspect existing storage in `/admin/filesv2`, browse an authorized directory and download through a lease. Verify external filesystem additions and denied access. With Collabora configured, open one `odt` from two sessions, save, and inspect history according to the root cooldown. Verify conflicts on managed roots; unmanaged roots provide only best-effort conflict checks. Test the real mount and export before production acceptance. |
| [Grids](/en/apps/grids) (`grids`) | Baseline | Each base is its own database on RSQL through the [shared application database connection](/en/docs/operations/runtime-configuration#shared-application-databases); the SQL console needs RSQL 1.4.0, and RSQL needs `RSQL_WRITE_TIMEOUT_MS=30000` or higher. Record files are stored inside the base (`grids.max_file_size_mb` caps one file; `grids.base_bytes` sets the storage of a new base). Imports and exports need the packaged SQLite rebuild subprocess and disk-backed temporary storage, see [Grids transfers](/en/docs/reference/grids-transfers#operate-transfer-jobs). | Create a test base with a table and a record, upload a small file to the record, and run a query in the base's SQL console. |
| [Mail](/en/apps/mail) (`mail`) | Baseline; an unconnected mailbox is not proof of provider readiness | Mailbox synchronization and delivery require configured IMAP/SMTP endpoints, TLS, credentials and network-policy approval. Users connect their own mailboxes through IMAP/SMTP; managed Google/Microsoft browser authorization is not available. Incoming automations need Mail's workload credential and mandates; AI steps need AI configuration, Spaces actions need Spaces. Recipient suggestions and participant contacts need the contact-directory app, Contacts by default (**Administration → Mail → Contact directory** or `cld mail admin contact-directory`). | Verify a test mailbox connection and synchronization; send only to an approved test recipient. Exercise one permitted automation if enabled. |
| [Notebooks](/en/apps/notebooks) (`notebooks`) | Baseline | Live collaboration requires WebSockets. Notes and attachments use Postgres. PDF export requires Gotenberg. External images additionally require outbound HTTPS from the Notebooks container to a public image address without redirects. An export reveals the server's egress address and the export time to the image host. S3 snapshots need per-notebook endpoint, region, bucket and credentials; they are optional. `notebooks.reindex_cron` and `notebooks.snapshot_cron` schedule maintenance. BM25 ranking is optional; see [Optional BM25 search ranking](#optional-bm25-search-ranking). | Edit a test note from two sessions; reload it and download an attachment. If snapshots are enabled, run and inspect one snapshot. |
| [Spaces](/en/apps/spaces) (`spaces`) | Baseline | Live updates require WebSockets. Attachments use Postgres. Calendar weather uses the shared weather service; the Weather app UI is not required for that in-process feature. | Create a disposable item/event, verify live updates and reload. |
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
| HTML/Markdown PDF | `gotenberg.url`, optional `gotenberg.username` / `gotenberg.password`, and configured limits/timeouts; [keep Gotenberg offline](#keep-gotenberg-offline) | Follow [PDF and templates](/en/docs/platform/pdf-and-templates). `GOTENBERG_URL` can bootstrap `gotenberg.url`; Dev Compose sets it to `http://gotenberg:3000`. A saved setting wins. |
| Browser push | `notifications.web_push_public_key`, `notifications.web_push_private_key`, browser subscription/permission and outbound push-service access | Test native notification delivery to an opted-in browser with Cloud visible and with no open Cloud tab. Notification history does not depend on browser push. |
| City search | Core’s Geoapify EU service (`geo.api_key`) | Sign-in required. Core `address.autocomplete` suggests up to five German cities for at least three characters and charges the installation-wide geo budget. `GEO_NOT_CONFIGURED` means an administrator must configure Core. `GEO_BUDGET_EXHAUSTED` includes its scope and reset time. Forecasts for known coordinates remain independent. |

For S3 snapshots, enter credentials in the individual notebook's snapshot
configuration, not invented global S3 credential environment keys. Snapshots upload
to public storage by default; internal S3-compatible storage requires an operator
allowlist as described below. Files (`filesv2`) uses
the Filegate 7.1.0 root and lease API; see [Files](/en/apps/filesv2) and the
[Filegate upgrade procedure](#upgrade-filegate-to-710).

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
4. Start the selected apps. OAuth checks Core at startup. Enroll its app key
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

Provide ClickHouse 26.9 or newer as one node on the internal network, with its
own persistent volume. Keep the instance dedicated to Pulse: ClickHouse user
management is instance-wide, so the service user can alter any user, including
ClickHouse admins. Whoever operates ClickHouse as admin can read all Pulse data.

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

## Verify readiness and upgrades

Resource readers may now return optional localized `context` and `status`
presentation strings. Upgrade Core and capability consumers before provider
apps start returning them: older strict reference schemas may reject the new
fields. Core adds nullable columns to its existing Assistant reference index
through its normal startup migration; no operator configuration is needed.
See [result references](/en/docs/platform/capabilities).

Universal Search result metadata may now carry a `format` for dates. Upgrade
Core before the apps: Core accepts the search of apps built by earlier
releases, but an earlier Core leaves out the search of an app built by this
release until Core is upgraded. See [Search](/en/docs/platform/search).

During the rollout to this release, and during a rollback to the previous
version, replicas of the previous version write no liveness key. While they
run, a replica that stops can still delete the shared registry entry once, and
surviving replicas restore it within 60 seconds. During a rollback, replicas of
this release also replace the previous version's entry with their own on their
next refresh until they stop. No configuration or rollout order is required.

Check `/_cloud/ready` on each service's **private** origin, then check gateway
registration and request an owned route through the public origin. The gateway's
own readiness response is not aggregate readiness for all applications.
Inspect `/admin/apps` and `/admin/observability` when Gateway operations
is installed. Missing optional providers may leave the process ready while
individual features remain unavailable.

For existing installations, review
[Deprecations and migrations](/en/docs/reference/deprecations-and-migrations)
before changing replicas. Use the coordinated identity cutover where required;
do not infer rolling-upgrade safety from a healthy old container. Mail's current
unreleased-alpha schema targets fresh installations, not automatic migration of
old alpha automation credentials.

Use [Build and deploy](/en/docs/operations/build-and-deploy) for immutable image
sets and preflight, [Scaling and shutdown](/en/docs/operations/scaling-and-shutdown)
for lifecycle behavior, and [Troubleshooting](/en/docs/operations/troubleshooting)
for failed routes or dependencies. Plan rollback against both schema and key
compatibility; replacing an image does not restore migrated data.

### Start replicas of one application together

Replicas of one application can now boot together without setup races causing
restarts. A starting replica waits while another runs setup, so its boot time
grows by the other replica's setup time. A replica that crashes or is stopped
during setup delays the others by at most about 60 seconds while its NATS lease
expires.

During the rollout to this release, a replica of the previous version takes no
setup lock. Restart old and new replicas of one app one at a time until all
run this release. Keep Core first: it creates the shared schemas and the
installation-wide `pgcrypto` extension other applications need. Updated app
migrations no longer create that extension independently.

Pulse base responses include `memberCount`, the number of configured person,
group and agent grants with access. The sidebar reads this authorized base
metadata; group sizes and general-access rules are not expanded into a people
count.

### Pulse agent telemetry actions

Pulse adds `base.create`, `base.clear_data`, `base.delete`, and `ingest.write`
to its capability catalog. The existing base creation policy and base grants
apply. Creation and ingest support remembered approval; clearing and deletion
ask every time. Source creation and update keep their existing approval rules.
The schema update records the creating access subject on new sources. Existing
source tokens and API writes continue working; sources without a recorded
creator need a new source for `ingest.write`. No data backfill is required.
Website collectors keep tokens in their backend secret store and send through
the existing HTTP ingest endpoint. See [Pulse](/en/apps/pulse#track-a-website-from-its-backend).

### Prepare Pulse's new data store

This update deletes all existing Pulse data without confirmation: bases,
members, sources, source tokens, measurements, dashboards, and saved queries.
Read [Pulse requires ClickHouse and starts empty](/en/docs/reference/deprecations-and-migrations#pulse-requires-clickhouse-and-starts-empty)
for the preparation steps, removed commands, and lack of an old-measurement
export path. Stop old Pulse replicas before starting the new image.

Provide and [connect ClickHouse](#provide-clickhouse-for-pulse) before resuming
collection. A fresh or reset installation creates no Postgres extension.
Measurements live in each base's ClickHouse database; Postgres keeps control
data and write reservations. Later starts preserve the new data.

### Draft messages through the messageDrafts role

The additive `messageDrafts` declaration lets applications offer message
drafts through their capability manifests. Mail offers it with the new
`message-draft.senders` Query and `message-draft.create` Action. Upgrade Core
before Mail: an older Core does not know the declaration and drops it without a
log. Mail's other capabilities stay available, but no application finds a
message-draft provider until Core is upgraded. Applications without the
declaration keep their manifest hashes. Existing Mail capabilities, their
permissions, and their schemas do not change. No new service, configuration,
or permission is needed. See [Message drafts](/en/docs/platform/message-drafts).

### Discover calendar sources

The additive `calendarSource` declaration lets applications offer calendars
through their existing capability manifests. Upgrade Core and the consumer's
`@k2b/cloud` package before expecting discovery. Older readers ignore the new
declaration; applications without it retain their existing manifest hashes.
An unreadable declaration is ignored as a whole while its other capabilities
remain available. Incompatible live sources produce one registry log per
manifest. See [Calendar sources](/en/docs/platform/calendar-sources).

Spaces adds read-only `calendar.list` and `calendar.events` Queries and
`GET /api/spaces/calendar/sources` and `GET /api/spaces/calendar/events` for
unbound user-backed callers, and the read-only page `/app/spaces/calendar`
(**Calendar** in the Spaces sidebar), which shows every source a person can
read. The existing Space iCal link and `event.agenda` remain available. No new service, configuration, or subscription is
needed. Verify source discovery and one authorized event read after upgrading;
a healthy container alone does not prove that the caller can read a calendar.
The aggregate reader has a 42-day view range, 100-calendar selection,
60-call/six-concurrent-call budget, 4 MiB page budget, and caller deadline.

Spaces builds two additional per-Space due-date indexes in the background
after migration. Startup and calendar reads continue while they build;
reads can take longer until the indexes are ready. Verify a busy week's
entries on every day after upgrading. The first HTML carries the days in
view and their display fields; opening an entry loads its details.
An incomplete-calendar warning remains after a successful detail read;
use **Try again** to reload the calendar.

### Upgrade Spaces event invitation drafts

Spaces no longer prepares invitation drafts from an event. Ship matching server,
browser and CLI assets together: the **Prepare invitation** dialog,
`spaces.event.invite` Command and `cld spaces invitation` commands are removed.
The item detail snapshot no longer includes `invitationContext`.
The removed routes are `GET /api/spaces/:id/items/:itemId/invitation-context`
and `POST /api/spaces/:id/items/:itemId/invitation-draft`; update callers before
upgrading. Existing Mail drafts and the invitation delivery table and data stay
in place. No data migration or new configuration is needed.

Mail's calendar invitation import, responses and event attachments remain
available. Verify that an event opens without invitation draft controls and
that an incoming Mail invitation still imports into a writable Space.

### Enable Code access to Spaces

Deploy Spaces with matching platform and Core versions that support
[normal Code sharing](/en/docs/platform/capabilities#code-access-at-the-target).
Spaces uses its existing access tables and live outbox. Verify View and Edit
shares on a disposable Space, ordinary revocation, and refusal at another Space
shared with all signed-in users. Code activation grants no target rights. See
[Code activation recovery](/en/docs/operations/code-activation) for the journal
migration and rollout constraints.

### Upgrade Spaces task writes

Spaces creates `spaces.item_create_requests` on startup for actor-scoped,
24-hour create receipts. Task creation, its receipt and outbox commit together.
The Spaces lifecycle starts an hourly NATS scheduler that removes expired
receipts in bounded batches and drains on shutdown.
Ship the matching server, browser and CLI assets together so new callers can
use assignment deltas, title preconditions and retry keys. No configuration or
new service is required. Verify one title conflict and one keyed create replay
after upgrading. See [Spaces task writes](/en/docs/reference/spaces-task-mutations)
for request fields, error codes and the retry window.

### Upgrade Spaces task deadlines

Spaces adds the nullable `spaces.items.deadline_date` DATE column and the `items_deadline_one_kind` check on startup. The check permits at most one of `deadline` and `deadline_date`. Existing timestamp deadlines remain timed; there is no backfill. API and capability consumers, such as scripts, agents and integrations, must accept `deadline` as either `YYYY-MM-DD` or an ISO instant and can use `deadlineAllDay` to distinguish them. Deploy the updated Spaces server and its matching browser and CLI assets together. Verify a date-only deadline, a timed deadline, and switching between them after the upgrade.

### Upgrade Spaces item templates

Spaces adds a nullable `spaces.item_templates.icon` column on startup. Its check
accepts Tabler classes such as `ti ti-report`, up to 80 characters. Existing
templates use the default icon for their kind. Template creation, updates, and
deletion now require Space write access, including agent credentials with write
scope. Readers can still list and read templates. No configuration is needed.
After upgrading, verify that a writer can create, edit, and delete a template
and that a reader cannot.

### Upgrade Spaces user claims and assignments

Spaces now assigns a person when they claim a task. On each start, an
idempotent backfill adds missing assignee rows for active user claims. It skips
claims whose user was deleted and service-account claims. No configuration is
required. The backfill logs only when it adds rows.

Assignee replacements that remove an active user claim holder now return
`409` unless the caller supplies that holder's `claimId`, with `force` when
acting for someone else. CLI and capability callers must release first.
Releasing your own claim keeps your assignment; forcibly releasing another
person's claim removes their assignment. See
[Implementation tasks and agent handoffs](/en/apps/spaces#implementation-tasks-and-agent-handoffs).

### Upgrade Mail to several assignees

This Mail release lets a conversation have several assignees and adds mailbox
grants that cover only assigned conversations. It needs no configuration
change. Its first start creates `mail.conversation_assignees`, copies every
existing assignment into it once, and creates `mail.mailbox_assigned_access`.
Platform administrators now need a mailbox grant like everyone else: an
incoming automation authorized by an administrator without one pauses its
Spaces authorization on its next run until that person has a grant with Write
access and authorizes it again.
From then on the new table is the only source of assignments; Mail keeps the
previous column `mail.conversations.assignee_user_id` at the earliest
assignee so that an older image still shows one of them.

Roll the Mail replicas over in one go. A replica of the previous version still
reads and changes only that column, so an assignment it changes after the copy
does not reach the new version, and it treats people with assigned-only access
as having no access. Open Mail tabs from before the update cannot assign until
they are reloaded. Third-party applications and saved workflows that use the
single assignee fields need the changes in
[Deprecations and migrations](/en/docs/reference/deprecations-and-migrations#mail-conversations-have-several-assignees).

Rolling Mail back keeps the new tables. The previous version then shows only
the earliest assignee and denies people with assigned-only access; assignments
it changes are lost when Mail is updated again. After the rollout, assign two
people to a test conversation and check that
`cld --json mail show <conversation-id>` lists both.

### Mail attachment thumbnails

Mail's list shows small thumbnails of image attachments. Its thumbnail endpoint
uses the isolated Linux image workers that the shared build adds to the Mail
image, two at once per process, with up to 64 requests waiting; beyond that it
answers 503 and the list shows a quiet image icon instead. Sources are limited to 25 MiB and
responses to 96×96 pixels and 48 KiB. Access is checked before reading and again
before returning the image. Browsers revalidate each thumbnail, so a revoked
access is never served from their cache. No setting, service, or migration is
required.

### Mail draft signatures

Mail adds the column `mail.drafts.signature_template_id` on its next start. No
configuration change is needed. Drafts keep their signature in that column
instead of in the editable text; see
[Deprecations and migrations](/en/docs/reference/deprecations-and-migrations#mail-drafts-keep-the-signature-outside-the-body).

Roll the Mail replicas over in one go. A replica of the previous version does
not read the column, so a message it sends from a draft that the new version
saved goes out without its signature. Rolling Mail back keeps the column and
has the same effect for drafts saved after the update. After the rollout, open
a new message in a mailbox with a default signature and check that the preview
shows the signature below the text.

### Mail reply drafts and suggestions

Stop all older Mail replicas before upgrading. Mail now keeps one open reply
draft for every conversation with `origin = 'user'`, including suggestions and
workflow review replies. Private automatic replies remain outside this box.
The irreversible F6 migration preserves committed sends (refusing two in one
conversation), then prefers human/adopted drafts to untouched suggestions,
then drafts with edit evidence before empty drafts, followed by edit time and
creation time. It erases the other drafts, writes activity entries,
records schema marker `4 (one_reply_draft)`, and logs counts.
Back up before upgrading; there is no SQL downgrade. Follow
[Mail reply draft consolidation](/en/docs/operations/mail-reply-draft-consolidation)
for delivery prerequisites, cleanup, counts and restart behavior.

Suggestions remain adopted after a person's first edit. Check that autonomous
updates to an adopted suggestion return `DRAFT_ADOPTED` (409). A suggestion
creation request without content can return `creationOutcome: suggestion_skipped`
when the reply box is occupied. Supplied body, subject, recipients or attachments
return `DRAFT_REPLY_BOX_OCCUPIED` (409) with the existing draft ID instead.
Neither outcome changes the occupied draft.

### Mail mailbox logos

On its next start, Mail adds `mail.mailbox_logo_versions`,
`mail.mailboxes.logo_version_id`, and
`mail.outbox_submissions.inline_logo_version_id`. No configuration change is
needed. Roll all Mail replicas together: an older replica ignores the frozen
logo in a queued message and sends HTML whose `cid:` image has no inline part.
A rollback has the same limitation for messages queued with logos.

Logos count toward the Mail database share, at most 100 KiB per immutable
version. Unused versions are removed hourly; current logos and versions still
needed by queued messages or Sent-copy retries are retained. Local sent copies
retain their inline images in the deduplicated Mail blob store, independently
of logo versions. After upgrading,
upload a test logo, preview a signature containing `{{ mailbox.logo }}`, and
schedule it. Check that the local copy shows the logo before provider sync,
then send it and check that it arrives as an inline image without a remote image link.

### Mail attachment checksums in message details

Mail message details include `checksum` on every attachment in the API, CLI,
and workspace responses. The value is the stored lowercase SHA-256 hex string,
or `null` when unknown. Clients can compare known checksums to identify the
same file; matching filenames alone do not establish equal content. This uses
the existing nullable column and needs no migration or configuration change.

### Mail workspace count cache

Mail reuses a reader's workspace view counts in the existing Valkey service for
up to 30 seconds. Reads after 15 seconds refresh the snapshot in the background.
A committed Mail live invalidation changes the mailbox's cache version before
its live event is delivered. The covering workspace refresh therefore reads the
new counts after an action; reload and the first browser render use one snapshot.
The standalone conversation-count API continues to compute fresh counts.

The cache needs no environment variable or operator-managed index. Mail adds two
small tables at startup: the current version per mailbox and transaction-local
pending invalidations. Pending rows are consumed at commit; versions advance in
mailbox order after domain writes. No message or conversation backfill runs.

A cold, expired, or invalidated cache computes the counts once per reader and
version. Concurrent opens share a Valkey lease; healthy owners renew it every
3.3 seconds. Fills across different readers use at most the shared SQL pool size
minus one connection (at least one). At capacity, background refreshes are skipped
and cold reads wait. Local and remote waiters have the same 30-second budget;
after that the workspace API returns `503 MAIL_COUNTS_REFRESHING`, and a mailbox
reload uses the existing service error page with a Home link. Browser reload
retries the same mailbox. Live refresh keeps the current view on failure; a retry
can reuse the completed fill.
The mailbox page and workspace-route handlers allow 40 seconds of idle time
while loading, then restore the normal request limit before responding. Database
statements time out after 30 seconds, and shutdown drains fills for at most
30 seconds. Mail never substitutes invented zero counts on this path.

If Valkey is unavailable, Mail computes directly with the same local concurrency
bound; reads can take longer. Entries expire on their own and contain only the
counts for their mailbox, person, and current visibility. No cache flush is needed.

The fast path needs a reusable snapshot. A continuously changing mailbox can
still pay for the authoritative aggregate after each committed live invalidation,
including background updates. Changes without live invalidation, including
assignment eligibility changes, age out within 30 seconds on the next workspace
read. Complete the rollout across replicas: an older image can reinstall the
previous invalidation function, leaving only age-based refresh until a new image
starts again.

### Mail storage for kept conversations

Mail adds the table `mail.conversation_keeps` and a trigger on
`mail.conversation_messages` on its next start. No configuration change is
needed. Replicas of an older Mail image do not know kept conversations and
still accept deletes, so update every Mail replica before people rely on
[Keep](/en/apps/mail#keep-conversations-that-must-not-be-deleted).

Mail stores every message it loads in Postgres: the original source, the
attachments a second time as decoded files for previews and downloads, and the
text for search. Identical files are stored once. Plan the Mail share of the
database at up to about twice the size the loaded messages take on the mail
server; one message is at most 128 MB. Mail keeps this data when the mail
server deletes a message, also without Keep, so keeping a conversation adds
only one small row and loads any of its messages that Mail had not loaded yet.
Keep changes what people see and what Cloud refuses: the copies stay visible,
and Cloud does not delete them. Like all Mail data, they stay in the database
and its backups; Mail has no automatic cleanup for message data.

Mail storage has no size cap, with or without Keep: only one message is
limited, to 128 MB. Watch the database's disk use and plan growth with the
mail volume. The stored sources and attachments are in
`mail.message_part_chunks`, so
`SELECT pg_size_pretty(pg_total_relation_size('mail.message_part_chunks'))`
shows the largest share.

### Queue Mail sender verification behind provider work

Mail no longer refuses a sender verification with `409 PROVIDER_BUSY` while a
sync or other provider work holds the mailbox. It keeps the verification as a
`verify_sender_identity` command that runs when it is its turn and ends within
10 minutes. No configuration change is needed. The first Mail start after the
update replaces the `commands_kind_check` constraint of `mail.commands` so that
it allows the new command kind. It does not read the table for this.

During a rolling update, Mail processes of the previous version leave these
commands to updated processes. A `cld` from before this release prints
`Verified` for a verification that still waits, so update `cld` together with
Mail. API clients that verify an identity or set up the default sender must
check `pendingVerificationCommandId` in the response: a `200` response no
longer always means that the identity is verified.

Rolling back keeps the wider constraint, and the previous version ignores
waiting verifications. After the next update, a verification that waited
longer than 10 minutes fails with `SENDER_VERIFICATION_TIMEOUT`, and the person
verifies the identity again.

### Index Mail's provider-message lookups

Mail builds `mail.remote_message_refs_provider_message_idx` concurrently
in the background. It accelerates matching a provider message across folders
without changing message identity rules. The command-target, provider-message,
and optional search builds share one renewable NATS lease and reserve their
SQL connection, so ordinary queries cannot queue behind an index waiting for
an old snapshot. Startup does not wait for these builds. A failed or busy
build is retried at the next start; check warnings from `mail:migrate` and
`pg_index.indisvalid` before expecting the new plan.

After deployment, compare interval deltas in `pg_stat_statements` for the
`SELECT DISTINCT remote_ref.message_id` statement that joins `mail.folders`
and filters `connector_ref ->> 'providerMessageId'`. The new statement adds an
`md5` equality before the full-ID equality, so it has a new query ID. Compare
old statement intervals with new statement intervals after the index is valid:
calls, total execution time and shared blocks read per call. The hash bounds
index entries for legacy oversized provider IDs; the full equality still
rejects hash collisions. This index does not reduce the number
of statements or row writes per idle sync run.

### Index Mail's per-message command lookups

After its first start with this update, Mail builds `commands_message_target_idx`
on `mail.commands` in the background with `CREATE INDEX CONCURRENTLY`, so
command writes and Mail's start continue. No configuration change is needed.
Until the index is valid, the lookups use the previous plan. One Mail process
builds an index at a time, including the optional BM25 search index. An
interrupted build is replaced on the next start.

### Update Assistant approvals for chats and websites

This release lets people remember an approval for one chat and allow a website
for one chat. It needs no configuration change. The first
Core start adds `conversation_id` to `ai.tool_approval_preferences`, replaces
the unique constraint `ai_tool_approval_preferences_unique` with the index
`ai_tool_approval_preferences_reach`, adds two columns to
`ai.pending_actions`, and creates `ai.web_addresses` for the addresses a
chat's searches returned and its read pages link to. Assistant adds two
columns to `assistant.code_agent_approvals`. A chat approval and a chat's
addresses are deleted with the chat, and an app's website approvals with the
app.

Two behaviors change for people. More built-in Actions can be remembered, and
`web_extract` and `fetch_file` now ask before reading an address that the
chat did not supply, which means an address that is not in the person's
message, a search result, or a link of a page read earlier. Search results and
pages read before the update are not recorded, so reading one of their links
in an existing chat asks once. Scheduled chat routines are retired; see
[Routines became Code](/en/docs/operations/routines-to-code).

Roll Core and Assistant over together. Before rolling Core back to an earlier
release, run the following in the Cloud database. An earlier Core expects the
old constraint when it starts, and it would apply a chat approval in every
chat:

```sql
DELETE FROM ai.tool_approval_preferences WHERE conversation_id IS NOT NULL;
ALTER TABLE ai.tool_approval_preferences
  ADD CONSTRAINT ai_tool_approval_preferences_unique UNIQUE (actor_user_id, tool_name, approval_scope);
```

After the rollout, ask Assistant in a chat to run code that reads one public
JSON URL twice. The first request asks and offers
**Allow this website for this chat**. After you choose it, the second request
runs without asking and shows its full URL with **Revoke**.

### Store complete Action review content

An Action review describes what it changes as a
[view](/en/docs/platform/capability-views#approvals) of up to 16 MiB of
serialized JSON, in addition to the 32 KiB compact review. Views up to 32 KiB
travel inline; larger ones load through the same content reference as before.
Ordinary capability results, views included, remain limited to 256 KiB.

Upgrade Core and every application that returns reviews together: Cloud
rejects the removed `preview` and `content` fields from an application. Until
Cloud 0.86, Core still accepts `presentation` from older applications and
converts or drops it. Cloud converts stored reviews and results that still
carry these fields into blocks when it reads them. Open approvals stay valid and their
digests do not change. See
[capability views](/en/docs/reference/deprecations-and-migrations#capability-views-replace-table-presentations-and-review-previews).

The existing `approvals.requests.details`, `ai.pending_actions.review`, and
chat or task message review snapshots hold the content. Assistant script calls
also keep their review in the existing `assistant.capability_calls.prepared`
snapshot. There is no additional
cache, table or retention setting. Budget database and backup capacity for
these copies; a fork also copies its historical snapshots. Full-content text
uses reversible JSON encoding inside JSONB, so control characters survive.
Single readers load one bounded snapshot; list and stream projections omit it.

Existing lifecycles still apply: open approvals wait at most 24 hours, approval
requests are pruned 90 days after expiry, and conversation deletion removes
its owned snapshots. Background turns and task transcripts follow the existing
90-day run-history lifecycle, including after task deletion. Deleting an approval
does not delete its historical chat copy. Roll back providers and callers together if reverting Core; an older
reader does not understand complete-content references.

Mail's coordinated caller migration is described under
[required send fingerprints](/en/docs/reference/deprecations-and-migrations#mail-send-requires-a-content-fingerprint).

### Record approvals as platform requests

This release records every approval that Assistant asks for as one
[platform approval request](/en/docs/identity/approvals). It needs no
configuration change. The first Core start creates the schema `approvals` with
the table `approvals.requests`, adds `approval_id` to `ai.pending_actions` and
`approval_decided_via` to `ai.tool_calls`, and gives every chat approval that
is still open a request. Assistant adds `approval_id` to
`assistant.capability_calls`. Core deletes a request 90 days after it expired.

Update Core before Assistant. Until Core has created the table, Chat code
that calls an Action which asks for approval fails. One behavior changes for
people: when an Action's review changes between the question and the run, for
example because a draft got another recipient, the chat asks again instead of
running the Action.

Rolling back keeps the new table and columns, and the previous release ignores
them. After the next update, Core gives the chat approvals that are open then a
request.

After the rollout, approve one Action in a chat, then check that its request
was used and that the decision is in the audit log:

```sql
SELECT app_id, action, status, decided_via FROM approvals.requests ORDER BY created_at DESC LIMIT 1;
SELECT action FROM audit.events WHERE target_type = 'approval_request' ORDER BY created_at DESC LIMIT 1;
```

The request shows `consumed` and `web_session`, and the event
`auth.action.approve`.

### Decide pending approvals in Cloud

This release adds [approval lists and decision channels](/en/docs/identity/approvals).
Core upgrades the `decided_via` CHECK constraint of `approvals.requests` on
start. The migration is idempotent. It replaces the existing constraint only
when it lacks `acp_bridge`. No configuration change is required.

Core serves the new `/api/approvals` list, counts, and decision routes.
They fall under Core's registered catch-all `/` prefix. Core does not declare
a separate `/api/approvals` prefix.

Update Core before Assistant and Mail. Both read the approvals list during
SSR through the platform service. Core must migrate the approvals schema
before they serve those pages.
Core also registers **Pending approvals** as a user notification.
Browser delivery is recommended. Users can change delivery in their settings.

Rolling back keeps the expanded constraint. The older release ignores the
new channel value. It does not apply the ACP restriction or serve the new
approval lists.

After the rollout, ask Assistant to send a Mail draft. Open
**My account → Approvals**, the Assistant's **Approvals** view, and the draft.
Check that each shows the waiting request.
Try to approve a `confirm` request through a client that sends
`x-cloud-client: acp`. It must return `403` and leave the request open.
Approve it in Cloud and check the decision in the audit log.

### Approve Actions in Cloud Login

Deploy the updated platform package and Core together. On start, Core adds
`cloud_login` to the `decided_via` constraint of `approvals.requests` and adds
two nullable timestamps, `actions_at` and `action_wake_at`, to
`auth.app_devices`. These migrations are idempotent. No configuration change
is required.

Update the Cloud Login image too. A newer Cloud still works with an older
Cloud Login server: that server answers Action wake-ups with `400`, which
Cloud ignores. Existing paired devices keep signing in. They show Actions
after the authenticator app updates, without pairing again.

The updated Cloud Login app no longer uses an app PIN. On a device that still
has one, the app asks for it one last time and then opens without it. Its
connected Clouds stay paired. If someone forgot the PIN, **Reset Cloud Login**
works as before; they then revoke the old device in Cloud and pair again. Tell
users that the device's own screen lock now protects their approvals.

After the rollout, ask for an Action through `cld` or an editor bridge. Check
that a paired device shows the request and that its decision continues the
waiting chat. See [Approve an Action](./app-approval.md#approve-an-action)
for the signed protocol and push rules.

Rolling back leaves the widened constraint and new columns in place. Older
Core ignores the columns and keeps the widened constraint. Existing sign-in
commands and pairing keys remain valid.

### End approvals when a device is revoked or the person signs out everywhere

Deploy the updated platform package, Core, and Assistant together. On start,
Core adds the nullable columns `decided_device_id` and `approver_auth_epoch`
to `approvals.requests`. When it adds the epoch column, it fills it once for
pending requests with the person's current epoch. Approved requests that are
not yet used at the upgrade, and Cloud Login approvals without a recorded
device, are treated as ended when used, so the chat asks again. The migration
is idempotent. No configuration change is required.

Rolling back keeps the columns; the older release ignores them and does not
check revocation when an approval is used. Requests the older release writes
keep no epoch, and the updated release treats them as ended. Pending requests
leave lists, and decisions on them answer as expired. Unused approvals are
cancelled when used, so the person is asked again.

After the rollout, approve an Action on a paired device, then check that the
request records the device and the epoch:

```sql
SELECT status, decided_via, decided_device_id IS NOT NULL AS device, approver_auth_epoch IS NOT NULL AS epoch
FROM approvals.requests ORDER BY created_at DESC LIMIT 1;
```

The request shows `consumed`, `cloud_login`, and `true` for both checks.

### Reuse Agent Skills folders

Update Core and Assistant together for portable Skill frontmatter, relative
reference links, and manual-only invocation. No schema migration or new
configuration is required. Skills with `disable-model-invocation: true` stay
available for explicit selection but disappear from model discovery; loading
by name is refused. Stored and exported links stay relative and are mounted
when a Skill loads. Existing absolute links keep working.

Update installed CLI plugins with `cld plugins update` to get
`cld assistant skills list`, `push`, and `pull`. See
[Reuse shared Skills](/en/docs/ai/files-projects-and-personalization#reuse-shared-skills).

### Run Assistant in editors

The Assistant `cld` plugin adds `cld assistant acp` (shortcut `cld acp`), an
ACP agent for editors such as T3 Code and Zed. It uses the existing Assistant
API and approval rules and needs no configuration or infrastructure change.
People who installed the plugin earlier get the command with
`cld plugins update`. See [Assistant in editors](/en/docs/ai/editors).

### Update browser notifications for grouping and badges

Deploy the updated platform package and Core together to enable
[grouped browser notifications and app badges](/en/docs/platform/notifications#browser-delivery).
No database migration or configuration change is required.

The browser checks for the new worker when a Cloud page is next loaded or
reloaded, and at the latest during a push or notification click once 24 hours
have passed since the last check. Its existing `skipWaiting()` and
`clients.claim()` lifecycle activates the new worker without waiting for tabs
to close. Already-shown notifications are unaffected. Older workers
ignore the optional group and badge fields until they update; existing
ungrouped notifications keep their behavior. Already-queued browser deliveries
without these fields remain valid.

Reload a Cloud page first, then verify that two notifications with the same group
replace each other on one registered device. Check badges in a browser that
supports the Badging API; lack of badge support must not prevent notification
display.

### Update browser notifications for previews

Deploy the updated platform package and Core together to enable optional
[browser notification previews](/en/docs/platform/notifications#browser-delivery).
No database migration or configuration change is required. Existing applications
send no preview, so their notifications keep the same behavior.

Older service workers ignore `preview` and show only the title until they update,
with the same page-load, push, and click timing described above. Reload a Cloud
page, then send a notification with a harmless test preview to a registered
device and verify that its text appears below the title. Send another without a
preview and verify that it shows only the title. Confirm that notification
history contains neither preview. Review the application's preview controls
before enabling sensitive content on lock screens or paired devices.

### Show app badges in the rail and app grid

The rail and the app grid can show a count on an application's icon when the
application declares
[`nav.badge`](/en/docs/frontend/layout-and-navigation#show-a-count-on-the-app-icon).
Chat declares `/api/chat/badge` and uses the same count for browser push.
Deploy its additive notification migration with the Chat image; see
[Chat notifications](/en/docs/operations/chat-notifications). Other applications
show counts only when they declare their own badge route.

Each application renders the shell with its own platform package, so badges
appear on the pages of applications built with this release; pages of older
images show the same rail without counts. Older releases ignore the field in
the registry. Once an application declares a badge, every open, visible tab of
a signed-in person sends one `GET` to that route after the page loads, at most
one per minute after that, and one more whenever a page asks for a fresh count
after a change. Each tab keeps at most one such request per route in flight
and gives up on one after a minute; requests asked for meanwhile share one
read after it. Hidden tabs send nothing. Count these requests when sizing the
application.

### Show app badges in the phone's app menu

On phones, the web shell has no bottom bar. The app menu shows the same count
on an application's icon as the rail. It reads no extra route: the counts come
from the rail's reads. No migration or configuration change is required.

### Let widgets declare settings

Widget settings need no configuration change. Core gains `POST /api/widgets/v1`
for repeated entries with their own settings. GET stays unchanged, so an older
Dashboard keeps working during a rolling deploy. See
[Declare settings](/en/docs/platform/dashboard-widgets#declare-settings).

An application image from before settings existed ignores them. An application
that declares settings needs a Core that forwards them; with an older Core,
it answers with its no-settings behavior. Deploy Core before a Dashboard that
uses settings.

`defineApp()` now rejects a widget ID that Core could never invoke: longer
than 188 characters, or with characters other than lowercase letters, digits,
`.`, `_`, `-`, and `:`. Such a widget only ever showed an error, so an
application that declares one now fails at startup instead.

### Upgrade the dashboard to one board

This release turns the dashboard into one board of widgets in three sizes; see
[Board and gallery](/en/docs/platform/dashboard-widgets#board-and-gallery). It
needs no configuration change. Deploy Core and the Dashboard together: the
Dashboard asks Core for each widget in a size (`widget=<key>@<size>`), which an
older Core does not understand, so its widgets would show as failed until Core
is updated. Applications can follow in any order; an application image from
before sizes existed ignores the size and shows its widget in the large size.

The Dashboard's first start adds the nullable column
`dashboard.user_settings.board`. Each person's saved settings are converted
once, on their next visit, into the board they saw: their order, a size per
widget from its zone and width, widgets they had switched off left out, and
their shortcuts kept. The old columns `hidden_widgets` and `widget_layout` are
emptied for that person as part of the conversion, and the name color in
`gradient` is no longer used. People who never changed a widget follow the new
default board. The per-device cookie `dashboard_widgets` is deleted by the
browser on the next visit.

The conversion reads the widgets of the applications registered at that
moment. A widget the saved settings name keeps its place while its application
is stopped. A person who never moved a widget, and only switched widgets off or
changed a zone or width, gets no widget from an application that is restarting
at their first visit; they can add it again from the gallery. Update the
applications right after Core and the Dashboard, so this window stays short.

Rolling the Dashboard back keeps the `board` column but shows every widget to
everyone whose settings were already converted, because their old settings are
empty. After the rollout, open the dashboard, select **Edit**, move a widget,
select **Done**, and reload: the widget stays where you put it.

### Render dashboard widgets on the server

The Dashboard's server render now asks Core for the board's widgets with the
signed-in person's own credentials, through the same `POST /api/widgets/v1`
the browser uses, and waits at most 160 ms. Widgets that answer in time are in
the first page; the others load in the browser as before. It needs no
configuration change. Each dashboard page view now makes one widget request
from the Dashboard to Core before the page is sent, and the browser then asks
only for the widgets still missing. A widget that answers within the budget is
called once per view, as before. A widget that misses it is called twice: Core
starts it for the server render, which stops waiting after 160 ms, and the
browser asks for it again. Count that second call when an application's widget
is slow. A Core without `POST /api/widgets/v1` answers with an error, and
every widget then loads in the browser.

### Show the start page's new widget kinds

The start page runs on UI v2, and widgets gain block kinds for a day bar, a
figure with a range, a history in slots, and rows with a time, a colour,
people, filled places and a deed, plus a headline for the line under the
greeting. See [Choose a block](/en/docs/platform/dashboard-widgets#choose-a-block).
It needs no configuration change.

Deploy Core and the Dashboard before Spaces, Venue, Weather, Gateway Ops, and
Accounts. An older Core rejects the new block kinds, so a widget of a newer app
shows as failed until Core is updated. Older applications keep working with
the new Core and Dashboard.

The Gateway Ops platform widget now reads the last 24 hours of traffic from the
minute rollups in one bounded statement per call. The Weather widget for one
place reads the cached full forecast instead of the current weather alone, so a
cache miss makes two provider requests instead of one. The Accounts widget
reads the first few pending requests in one more bounded statement when there
are any.

### Hold back browser notifications during quiet time

Deploy the updated platform package and Core together to enable
[do not disturb and quiet hours](/en/docs/platform/notifications#do-not-disturb-and-quiet-hours).
Core creates the `notifications.quiet_times` table when it starts, and no
configuration is required. Nothing changes for a person until they pause
notifications or save quiet hours under **My account → Notifications**.

From then on, Core's delivery worker drops recommended browser notifications
during that person's quiet time instead of postponing them. The delivery
becomes `suppressed` with `do_not_disturb` or `quiet_hours`, and its waiting
email or deployment-channel fallbacks end with the same code, so no email
replaces the push. Required deliveries and email chosen first still go out.
Expect these codes in notification history and under **Observability →
Notifications**; they are not delivery failures.

To verify, pause notifications for an hour on a test account with a registered
browser, send it a test notification, and check that its history shows the
browser delivery held back by do not disturb and no fallback email. Resume,
send again, and confirm that the push arrives. An older release ignores the
table, so a rollback turns quiet time off and keeps the saved settings.

### Enable resource permalinks

Deploy Core and the owning applications together to enable resource permalinks.
Core serves `/open/<type>/~<encoded-id>` and registers `/open` with the gateway;
owners provide permission-aware top-level `open` destinations in their readers.
The `~` prefix is required; links without it return 404.
Deploy Core before clients start exposing these links, because older Core images
return 404. Updating Core alone does not update Mail's draft destination or
other owning-app readers. No configuration or database migration is needed.

During a rolling update, Core accepts an older reader's validated `edit` link
when it has no `open`. This preserves existing writer links, but cannot repair
a destination that requires more access than the reader. Update Mail with Core
so readable drafts open the read view for readers and the composer for writers.
MCP advertises its consumer `refs[].href` field in the output schema; owning-app
responses retain the strict provider ref schema.

Verify permalinks while signed out, as a writer, as a reader and without access.
Sign-in must preserve the return URL, and the destination page must recheck
current permissions, including revocation after resolution. Missing access,
offline apps and missing destinations show Core's 404 page. Existing readers
without links keep working through capability calls. See
[Resource links](/en/docs/platform/capabilities#resource-links).

### Draw the widget kinds in capability views

Capability views gain `Timeline`, `List`, `Figure`, `Ticks`, `Status` and
`Links`. Core and applications may be updated in any order, and no
configuration or database migration is needed. Until Core runs the release
with these kinds, it asks for view level 1, and updated applications answer it
with the same words as text. During a rolling update, replicas of both releases
may answer, so a result reads as text or as a drawing.

A result that Core kept for a retried Action follows the level of whoever
retries. An open approval whose recorded view cannot be shown any more says
that it needs a new review; people decline it and ask for a new one. See
[View levels](/en/docs/platform/capability-views#view-levels).

### Bound and expire workflow events

This release limits workflow events and stops `workflows.event` from growing
without bound. It needs no configuration change. Both limits are fixed:

- An emit whose `data` or `context` is larger than 16 MiB fails with
  `WORKFLOW_EVENT_TOO_LARGE`. Mail emits every message without its body, and the run reads the
  body from Mail when a step needs it.
- 30 days after dispatch or dead-lettering, Core deletes the event's
  deliveries and empties its data, context, and authorization snapshot, once no
  queued, running, waiting, or needs-attention run references it. The row and
  its dedupe key stay, so deduplication keeps working. Run details show the
  event payload as expired.

The first Core start adds the column `workflows.event.payload_expired_at`.
Core then builds two indexes for the retention sweep in the background with
`CREATE INDEX CONCURRENTLY`, so event and run writes continue during the
build. The first sweep starts when both indexes are valid and empties old
payloads in batches of 1,000 every 6 hours. PostgreSQL reuses the freed space
for new rows; the table files shrink only after `VACUUM FULL` or a similar
rewrite. See
[Size and retention](/en/docs/automation/emit-events-and-start-runs#size-and-retention).

### Retained routine archive

The routine scheduler and its 90-day pruning job are removed. Existing definitions,
occurrences and run logs stay read-only, without live user/chat cascade deletion.
Operators must include them in backup and retention procedures. Export definitions
before upgrading; see [Routines became Code](/en/docs/operations/routines-to-code).

### Assistant approval choices

**Always approve** is no longer offered on Assistant questions; choices made
earlier still apply until the next major release.

### Retired routine history

Scheduled chat routines are retired. Export definitions before upgrading and keep an archive backup; see [Routines became Code](/en/docs/operations/routines-to-code).

### Approve OAuth sign-ins in Cloud Login

Update **Core before OAuth** to enable the
[`login_hint` device flow](/en/docs/identity/oauth#approve-in-cloud-login).
An older Core cannot accept these requests; OAuth returns HTTP 503
`temporarily_unavailable`. Nothing changes for clients that do not send
`login_hint`.

`cld login --user` needs all three parts: Core, then OAuth with the
`login_hint` handoff, then Cloud Login with terminal sign-ins. Only Cloud Login
on a paired device shows the request. Without `--ttl`, such a login lasts
`user.session.expiry_hours`; browser and `--device` logins without `--ttl` stay
at 90 days. `--ttl` only shortens a login, the Cloud caps it at
`user.session.expiry_hours`, and `cld` shows the actual end. Cloud Login shows
the requested rights in plain words and approves with a single tap; people who
want fewer rights sign in with `cld login --scope`. When discovery lacks
`cloud_login_hint_supported`, `cld` refuses `--user` and prints the matching
`--device` command. When it lacks `cloud_login_ttl_supported`, `cld` refuses
`--ttl` and asks to sign in without it. See
[Upgrade the three components](/en/docs/operations/app-approval#upgrade-the-three-components).

### End OAuth sign-ins sooner

OAuth logins can request a shorter absolute lifetime with `ttl`, capped at
`user.session.expiry_hours` and the 90-day default; see
[Login lifetime](/en/docs/identity/oauth#login-lifetime). It needs no
configuration change. Without `ttl` or `login_hint`, logins keep their 90-day
refresh family.

Deploy Core with or before OAuth. OAuth now asks Core for access and ID tokens
shorter than one hour when a login ends within the hour. An older Core
rejects any lifetime other than 3600 seconds with HTTP 400. Such a sign-in or
refresh fails with `server_error` (HTTP 500). OAuth maps only Core's HTTP 403
to `invalid_grant`. Core also caps every refreshed token at its refresh
family's end. OAuth's first start adds the nullable column
`oauth.device_authorizations.login_lifetime_seconds`. A rollback ignores it
and issues 90-day logins again.

### Upgrade Contacts from before short IDs

If Contacts never finished assigning short IDs, start it once on Cloud v0.45.0
and wait until `/_cloud/ready` answers ready before upgrading further.
An installation that started Contacts on any release from v0.7.0 through
v0.45.0 needs no action. See the
[Contacts short-ID upgrade path](/en/docs/reference/deprecations-and-migrations#contacts-requires-finished-short-ids).

### Discover Commands from navigation apps

The global palette now hides Commands from apps outside a person's navigation.
No configuration change is needed. The slash menu offers the same Commands in
**Open in apps**, except those of its own app. Both surfaces require Commands
that accept an empty input. The target page still checks access.

### Index the messages people sent for Recent

The slash menu's **Recent** section reads the newest messages a person sent.
The first Core start builds the partial index `idx_ai_messages_sent_by_person`
on `ai.messages`, covering only people's own chat messages. It needs no
configuration change. Like the other `ai.messages` indexes, Core builds it
during its migration: writes to `ai.messages` wait until it is done, so on an
installation with a large chat history the first start takes longer. A
rollback keeps the index; an earlier Core ignores it.

## Coordinate an existing installation's identity upgrade

Use one maintenance window for the gateway, Core, OAuth, applications, and
background workers. Replacing images alone is insufficient when the old
installation lacks NATS or the identity secrets below. Record the actual image
digests and source revisions; an approximate installation date does not identify
which migrations apply. The identity checks do not replace the separate Sync,
Notebook, or application-schema upgrade checks.

### Prepare before stopping services

1. Pull a complete immutable release image set and retain the previous image
   digests and deployment configuration for recovery. Include independently
   deployed apps and workers in the inventory; old processes must not keep
   writing after the migration.
2. Preserve the existing `APP_SECRET`, database, and saved public `app.url`.
   If Core identity keys already exist, preserve their current KEK. If this is
   the installation's first Core identity release, provision an independent
   `CLOUD_IDENTITY_KEY_ENCRYPTION_KEY` for Core; Core creates its signing keys
   during startup. Do not replace a KEK protecting existing rows with a newly
   generated value.
3. When running OAuth, supply
   an enrolled `oauth` app key, or give the same legacy
   `CLOUD_OAUTH_BROKER_SECRET` to Core and OAuth. OAuth needs no workload-credential
   provisioning. Supply private Core/OAuth origins as described in
   [Runtime configuration](/en/docs/operations/runtime-configuration), and check
   NATS, database, cache, private-network, and clock prerequisites above.
4. Quiesce user writes and new background work while old workers finish accepted
   work. Close Notebook editing connections and prove that their final updates
   reached durable snapshots before stopping the old snapshot workers. For an
   existing NATS installation, use the applicable
   [snapshot cutover check](/en/docs/operations/notebooks-snapshot-cutover).
   That NATS check does not inspect Redis-backed Sync v5 history; a v5 upgrade
   needs snapshot coverage established against the old release first.
5. Stop all old application processes after their drain checks pass. Take a
   consistent recovery backup of Postgres, the applicable broker state, file
   storage, and the independent deployment secrets. Verify the restore path
   before allowing new migrations to run. Keep ingress restricted.

### Start the new release and verify it

1. Check persistent infrastructure, then start updated Core alone. Wait for
   migrations, key initialization, and its private `/_cloud/ready` endpoint.
   Confirm that the private session and invocation JWKS endpoints respond.
2. Start updated OAuth and the other selected apps, then the gateway. OAuth
   checks Core's authority before its migrations. Check every service's private
   readiness and its registered public route; gateway health alone is not enough.
   The supplied Compose orders OAuth after Core, but does not impose that order
   on every other application. Core and OAuth must run the same new release;
   OAuth sign-ins and refreshes fail until both are updated. Update every
   application built on `@k2b/cloud` to enforce the live account-epoch check.
3. Sign in again with the installation's normal account method. Check logout
   and re-login, an authorized app page, global search, a dashboard widget, and
   a Notebook edit that survives reconnect and reload. If OAuth is used, test an
   existing client's authorization and refresh flow through the real HTTPS
   ingress. Old browser sessions and old OAuth access/ID tokens are rejected;
   client registrations and client secrets are retained. Existing OAuth sign-ins
   of people end once, including their refresh grants and unredeemed codes.
   Run `cld login` again and reconnect MCP clients and other apps. See
   [OAuth sign-ins end once on upgrade](/en/docs/reference/deprecations-and-migrations#oauth-sign-ins-end-once-on-upgrade)
   for rolling-update behavior.
4. Check startup logs and the
   [JSON metadata repairs](/en/docs/operations/repair-jsonb-containers). Those
   repairs run on startup; no blanket manual repair or database reset is needed.
   Apply each app's separate schema requirements before enabling it. Provision
   Mail's workload credential only if its background integrations are used;
   routines without a mandate require owner recreation. Neither is
   an OAuth startup prerequisite.
5. For the supplied platform Compose, run the read-only
   [fleet check](/en/docs/operations/build-and-deploy#deploy-the-service) against
   the new release. Review each app's Sync resources and failures, then reopen
   normal traffic. Keep backups and retired broker resources through acceptance.

If a startup or functional check fails, keep traffic restricted and inspect the
owning service. Do not restart old binaries against the migrated database or
flush shared Valkey/NATS state. Restore the coordinated pre-upgrade data,
secrets, and old image set if rollback is necessary. See the
[identity cutover contract](/en/docs/reference/deprecations-and-migrations#jwt-only-sessions-and-internal-invocations)
for token compatibility and [Identity key operations](/en/docs/operations/identity-key-operations)
for key recovery.

## Enable nested capability Queries

Upgrade Core and the applications taking part in a nested Query to the same
Cloud release before using `context.query()`. Older invocation verifiers reject
the child token's new parent binding. Core adds three nullable columns to
`capabilities.executions` during its normal migration; existing history remains
readable.

Set the existing `CLOUD_CORE_INTERNAL_ORIGIN` on the calling application and
allow its private requests to Core's
`POST /api/_internal/identity/v1/invoke-child` route. Core and the target
application need their shared Valkey connection. Core holds a short-lived
exchange lease there, containing revocation coordinates and turn metadata,
never the original session cookie or bearer credential. Optional lease setup
runs after signing commits and gets 1% of the 30-second parent-token window
(300 ms); a failed or stalled store disables nesting. Leases expire within
the parent's 30-second token lifetime. Cleanup starts when dispatch ends and
does not delay the original response; expiry bounds cleanup failures.
Unavailable or lost lease state disables nesting without failing the original
invocation. It denies the nested Query; do not substitute an
application permission cache.

The initial budget permits one child Query and no further nesting. Mandate
policies and Assistant tool restrictions must include that Query explicitly.
Check a permitted reader, a denied reader and cancellation before enabling the
consuming workflow. Use `requestId`, `parentInvocationId` and `viaAppId` in
capability execution history to inspect the chain. See
[App capabilities](/en/docs/platform/capabilities#read-from-another-capability-handler).

## Upgrade from Sync v5

The Redis-backed Sync v5 runtime cannot read or write Sync v6 state. Finish or
explicitly reconcile accepted work before switching all applications together.
Notebook updates must be fully snapshotted into Postgres before the cursor
schema changes. Follow the repository's Sync v6 migration runbook; backing up
Redis alone does not prove that a notebook snapshot includes its last update.

Use the Sync view in Gateway Ops to inspect each application's resources,
schedules and dead letters. Requeue and manual schedule runs are administrator
actions routed through Core with target-bound invocation credentials.
Use the separate NATS view for infrastructure diagnostics. Configure its
system-account credentials only on Gateway Ops and set up independent outage
monitoring as described in [NATS operations](/en/docs/operations/nats-operations).

## Upgrade from Sync 6.2.0

Deploy Cloud's pinned Sync 6.4.0 version after stopping every old producer and
worker. Old workers can overwrite or delete repaired coalescing claims, so
these versions must not share a running fleet. Keep Postgres, Valkey, and NATS
data and take backups before starting the new release. If readiness reports a
`ResourceDriftError`, repair only the named resource as the migration runbook
describes: a drifted consumer is deleted alone and its stream keeps the
retained work; a drifted stream is deleted only where the runbook lists its
work as ephemeral or recoverable from Postgres.

First quiesce new work while old workers can finish. Complete the
[notebook snapshot checks](/en/docs/operations/notebooks-snapshot-cutover) and
the [FreeIPA backfill checks](/en/docs/operations/freeipa#backfill-account-expiry-dates).
Keep retired broker resources through verification.

Grids requires a fresh schema when replacing an older Grids storage layout;
there is no in-place upgrade. See [Grids schema reset](/en/docs/reference/deprecations-and-migrations#grids-starts-with-a-fresh-schema).

If Sync reports a legacy pending claim without queued input, reconcile that
specific job against its application's durable state before clearing its
claim and resubmitting it. Do not clear claims in bulk or fabricate lost input.
After startup, verify each application's resources, schedules, and dead letters
through Core, plus normal domain reads and recovery.

Application authors remove calls to `syncOps.registerDeadLetters()` and
`syncOps.registerScheduler()`: Cloud discovers native handles automatically.
Custom administration clients must include `queue`, `job`, or `topic` in dead-letter
mutation paths, between `/dead-letters/` and the resource name.

## Exact Notebook source appends

Clients that save source in chunks require a Notebooks deployment whose
`note.edit` capability accepts `separator: "none"` on append operations.
Upgrade Notebooks before enabling those clients. Existing append calls retain
their paragraph behavior; capability request limits, permissions, and revision
checks are unchanged. See [Notebooks](/en/apps/notebooks) for chunk limits and
recovery after a lost response.

## Optional BM25 search ranking

Notebooks, Mail, Assistant conversations, AI memories, and AI Skills
search with native PostgreSQL full-text search. BM25 ranking with
`pg_textsearch` is optional; it changes the order of matches, not which
matches a user may see. This integration was verified with `pg_textsearch`
1.4.0 and 1.5.1 on PostgreSQL 17. The extension supports PostgreSQL 17 and 18;
check its [installation instructions](https://github.com/timescale/pg_textsearch)
against your operator-managed database before enabling it. Read
[Keep the library loaded while BM25 indexes exist](#keep-the-library-loaded-while-bm25-indexes-exist)
first: enabling BM25 is easy to undo only while the library is still loaded.

1. Install the extension package matching the database major version and architecture.
2. Add `pg_textsearch` to `shared_preload_libraries` and restart Postgres during
   an approved maintenance window.
3. Enable it in the Cloud database with `CREATE EXTENSION pg_textsearch`.
4. Restart Core, then Notebooks and Mail. Their setup creates the BM25 indexes.

| Application | BM25 indexes |
| --- | --- |
| Assistant conversations (Core) | `ai.conversations_search_bm25_idx`, `ai.messages_search_bm25_idx` |
| AI memories (Core) | `ai.memories_search_bm25_idx` |
| AI Skills (Core) | `ai.skills_search_bm25_idx` |
| Notebooks | `notebooks.notes_search_bm25_idx` |
| Mail | `mail.message_contents_bm25_idx`, built in the background; see [Optional Mail search ranking](#optional-mail-search-ranking) |

Step 3 can happen without you. On PostgreSQL 17 and later, Core's AI setup and
Notebooks setup run `CREATE EXTENSION IF NOT EXISTS pg_textsearch` when the
package is installed. Without the preload this fails and setup continues with
native search. With the preload and a database role that may create the
extension, it succeeds. A Postgres image that preloads `pg_textsearch`
therefore creates the extension and the AI and Notebooks indexes on the next
start, and from then on the database needs the library. Mail
builds its index on its first start after the extension exists. Run step 3
before restarting to create every index in one pass.

Mail checks extension and index availability on every search, so
running processes use the indexes once they are ready. Assistant
conversations, AI memories, AI Skills, and Notebooks check once per process
and use new indexes after Core or Notebooks restarts. If the extension or an
index is absent, native search remains active. Ordinary database failures are
still reported as errors.

Keep the existing database's storage and major version unchanged when testing
BM25 in a separate environment. Verify both search modes with real application
articles and the required language; a healthy Postgres container alone does
not prove that the optional indexes are usable.

### Keep the library loaded while BM25 indexes exist

BM25 is optional when you set it up, not afterwards. Once any index above
exists, Postgres rejects every statement on its table unless `pg_textsearch`
is in `shared_preload_libraries`. Reads, writes, `DROP INDEX`, and
`DROP EXTENSION pg_textsearch CASCADE` all fail:

```text
ERROR:  pg_textsearch must be loaded via shared_preload_libraries
HINT:  Add 'pg_textsearch' to shared_preload_libraries in postgresql.conf and restart the server.
```

When the package is missing from the server entirely, the same statements fail
with `could not access file "$libdir/pg_textsearch"`, and a server that still
lists `pg_textsearch` in `shared_preload_libraries` does not start.

Native search cannot take over, because it reads the same tables:

- Core setup stops with this error, so Core does not start. Notebooks setup
  fails the same way.
- Mail usually starts, but conversation lists, messages, search, and
  synchronization fail, because they read and write `mail.message_contents`.
  An upgrade whose Mail setup changes that table stops Mail setup too.

Treat the preloaded library as part of the database. Every server that runs it
needs the package installed and `pg_textsearch` in `shared_preload_libraries`:

- streaming replicas and standbys that serve reads or can be promoted;
- any server you restore a backup into;
- the new cluster of a major-version upgrade, which must be PostgreSQL 17 or
  later;
- a replacement Postgres image or configuration. The `postgres:17-alpine`
  image, for example, does not include the package.

#### Recover a server without the library

1. Install the package matching the server's major version.
2. Add `pg_textsearch` to `shared_preload_libraries` and restart Postgres.
3. Restart Core, then the other applications. Processes that kept running may
   have switched to native ranking and return to BM25 only after a restart.

The tables and BM25 indexes are intact; nothing needs to be rebuilt.

#### Return to native search

Remove BM25 while the library is still loaded:

1. Stop Core, Notebooks, and Mail, so that their setup cannot recreate the
   extension or its indexes.
2. In the Cloud database, remove the extension together with every BM25 index:

   ```sql
   DROP EXTENSION pg_textsearch CASCADE;
   ```

   Dropping only the indexes is not enough: while the extension remains, Core,
   Notebooks, and Mail create them again on their next start. Run the same
   statement in every other database on this server that has the extension.
3. Remove `pg_textsearch` from `shared_preload_libraries` and restart Postgres.
   Do this before starting Cloud again; otherwise setup can recreate the
   extension.
4. Start Core, then the other applications. Setup logs that the optional BM25
   indexes are unavailable and keeps native search.

Mailboxes set to `pg_textsearch` then search natively;
`cld mail operator status --mailbox <mailbox>` shows `search postgres (fallback)`.

#### Restore a backup without the library

With default options, `pg_restore` into a server without the library restores
every table and row, but exits with status 1: creating the extension and each
BM25 index fails. The restored database then searches natively. With
`--single-transaction` or `--exit-on-error`, the restore stops at the
extension before any table exists. To restore a custom-format dump without
these errors, with or without these options, leave the BM25 objects out:

```bash
pg_restore --list cloud.dump | grep -v -E 'pg_textsearch|_bm25_' > restore.list
pg_restore --use-list restore.list --dbname <target-database> cloud.dump
```

Compare the two lists first: only the extension, its comment, and the indexes
in the table above may be missing. To keep BM25, restore into a server that
preloads the library instead.

A plain-format dump restored with `psql` reports the same errors. By default
`psql` continues, restores the data, and exits with status 0; with
`ON_ERROR_STOP` it stops at the extension before any table exists. Check that
every error names `pg_textsearch` or `bm25`, or restore into a server that
preloads the library.

### Files capability downloads

The Filegate public origin must be reachable from the requesting user's browser
or CLI. See [private file lists and downloads](/en/apps/filesv2#compose-private-file-lists-and-downloads)
for the capability flow, lease expiry, and access checks.

## Upgrade Filegate to 7.1.0

This Cloud release uses `@k2b/filegate` 7.1.0. Upgrade the Filegate server to
7.1.0 before starting the updated Files application. The development Compose
configuration uses `ghcr.io/k2b-dev/filegate:7.1.0`; production operators update
their independently managed Filegate service.

Stop Filegate and take a coordinated backup of its roots, including `.filegate`,
and its complete `state_dir`, preserving ownership, ACLs, extended attributes,
and inode identity. Keep the root paths, configuration, token and state directory
in place. The first 7.1.0 startup rebuilds each index still stored in format 2
once; allow additional startup time for large roots. File IDs, managed revisions,
versions and upload sessions are retained. Do not delete the state directory to
force a rebuild.

After startup, verify authorized browsing, filename search, upload and download,
and denied access on each storage area. Restart any paginated query that returns
`409 cursor_invalid`: the daemon restart invalidates old cursors. Search scans
have a ten-second server budget; if Files reports a search limit, narrow the
folder or query before retrying.

See the [Filegate 7.1.0 release notes](https://github.com/k2b-dev/filegate/releases/tag/v7.1.0).

## Optional Mail search ranking

Mail searches with native PostgreSQL full-text search on every supported
version. With `pg_textsearch` installed as described in
[Optional BM25 search ranking](#optional-bm25-search-ranking), Mail ranks with
BM25 once its index `mail.message_contents_bm25_idx` is valid. Mailboxes set
to `postgres` keep native ranking.

Mail creates the index itself. After its schema setup, every Mail start checks
for the extension and the index. If the index is missing or invalid, Mail
builds it in the background with `CREATE INDEX CONCURRENTLY`:

- Mail starts and searches natively while the index builds; mail keeps
  arriving.
- One Mail process builds at a time, coordinated through a NATS lease. A build
  that another process or an operator is still running is left alone. Postgres
  hides which index another database role builds, so while another role builds
  any index in the same database, Mail logs that and leaves the build to its
  next start. Every step is a single statement without session state, so the
  build also works behind a transaction pooler.
- The build has no time limit. With `pg_textsearch` 1.5.1, a build reacts to a
  cancel request or `statement_timeout` only after it has read every message,
  so a limit would only discard a finished build.
- A build that fails is removed, logged as a warning from `mail:migrate`, and
  tried again on the next start. An invalid index left by an interrupted build,
  or an index of another kind under the same name, is replaced on the next
  start.

Build time grows with the stored message text. With 92,000 invented messages
of about 1 KB of text each on PostgreSQL 17 and `pg_textsearch` 1.4.0, the
build took 18 to 24 seconds and the index used 34 MB. While it runs, the build
holds a lock that keeps autovacuum and other schema changes on Mail messages
waiting. The current Mail setup does not need that lock once its indexes exist,
but an older Mail image that starts during the build waits for it and can fail
its setup until the build finishes.

To decide when the build runs, create the index yourself before Mail starts,
for example in a maintenance window. Mail then finds the valid index and skips
its build:

```sql
SET statement_timeout = 0;
CREATE INDEX CONCURRENTLY IF NOT EXISTS message_contents_bm25_idx
  ON mail.message_contents
  USING bm25 ((COALESCE(subject, '') || ' ' || COALESCE(subject, '') || ' ' || COALESCE(plain_text, '')))
  WITH (text_config = 'simple');
```

Check a mailbox with `cld mail status --mailbox <mailbox> --json`:
`search.pgTextsearchInstalled` shows the extension, and `search.bm25Ready`
turns `true` once the index is valid. To return one mailbox to native ranking,
run `cld mail configure --mailbox <mailbox> --search-backend postgres`. To
remove BM25 ranking for every mailbox, drop the index:

```sql
DROP INDEX CONCURRENTLY IF EXISTS mail.message_contents_bm25_idx;
```

Mail builds the index again on its next start while the extension stays
installed, so set the mailboxes to `postgres` first if BM25 should stay off.
Dropping Mail's index does not remove the need for the preloaded library while
the other BM25 indexes exist; to stop using `pg_textsearch` entirely, follow
[Return to native search](#return-to-native-search). See [Mail search in large mailboxes](/en/apps/mail#search-in-large-mailboxes)
for how search bounds its work.

### Browser map images in PDF

Map image exports reuse the browser's existing Cloud map and the isolated
print-image decoder. They require no new service, provider key, network access
for Gotenberg or credential forwarding. The application must bound its multipart
request before parsing, authorize the saved document and bind uploaded images to
its current revision. Headless exports without a browser capture retain an
explicit map-image omission or fail when images are required. See
[Upload browser map snapshots](/en/docs/platform/pdf-and-templates#upload-browser-map-snapshots).

### Assistant saved maps

AI Core's existing migration creates `ai.maps` in its PostgreSQL database.
Conversation deletion removes its maps. Map changes require the current owner
and an unchanged revision; concurrent edits are rejected before provider work.
No new service, environment variable, or browser credential is required. Configure
Geo in Core to enable provider queries; without configuration, Assistant keeps
the conversation and shows the unavailable state without requesting map assets.
Core reserves estimated routing costs from straight-line distance × 2.0.
Actual overruns are recorded and stop further paid steps until the person
explicitly continues. Geoapify does not guarantee a cap on its side.

### Named place searches

Core's `place.search` accepts an optional `name` filter within its required
categories and geographic controls. Assistant route searches expose this filter.
Existing category-only callers continue to work. There is no new configuration,
migration, or service requirement; searches use the existing Geoapify key and
credit budget. See [Places and maps](/en/docs/platform/places-and-maps).

### Administrative Cloud app pairing

Deploy Core and the `pwa` application from the same release before enabling
administrators to pair the Cloud app from Accounts. Core startup adds the
initiating administrator and device-confirmation hash to app pairings, extends
the existing pairing state constraint, and stores the setup administrator on
paired devices for notification retries. The migration is additive and retains
existing self-pairings and devices. It needs no new configuration, service or
secret. Allow Core's startup migration to finish before serving the new routes.

Administrative pairing pauses after the web code match until the claiming
device explicitly confirms its named account and setup administrator. Older
clients that only poll completion remain waiting and receive no credentials;
reload the installed app to use its current confirmation screen. Verify this
boundary with an administrator web sign-in less than ten minutes old and an
active test account: reject once and check that no device appears, then start
again and confirm on the device. Check the account's device list, paired-device
notice and audit identities. Self-pairing and Cloud Login keep their existing
flows. See [administrative Cloud app pairing](/en/docs/reference/account-administration#pair-the-cloud-app-for-another-account)
for endpoints and states.

## Capability content provenance after the upgrade

Capability Query, Action, review, and stream handlers receive the framework-derived `via`
metadata (`assistant`, `mcp`, or `null`). Application authors must persist and display it when implementing Actions that
create or change visible content. Existing stored content is not backfilled.
This adds no permission and needs no operator configuration. See
[App capabilities](/en/docs/platform/capabilities).

## Chat posting Action after the upgrade

Deploy Chat with `chat.message.post` to let authorized background callers post
results into existing Chat conversations and channels. It uses current write
access and the normal Chat rate limits; its explicit policy grants no access.
No new service, setting, secret or data migration is required. Existing item
discussions keep `chat.discussion.post`. See [Post a message to a Chat
conversation](/en/docs/platform/chat-discussions#post-a-message-to-a-chat-conversation).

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
