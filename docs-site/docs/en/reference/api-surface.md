---
title: API surface
navTitle: API surface
section: Reference
order: 1205
description: Choose a supported Cloud import and check its runtime and stability.
tags: [api, imports, boundaries, compatibility]
updated: 2026-12-08
---

# API surface

Cloud separates APIs by runtime. Use the entry point for the code you are
writing.

`Supported` means application code may depend on the documented use. It does
not make every symbol in a mixed barrel an application API. `Platform-owned`
is for Cloud itself. `Advanced` paths are public exports, but application code
should use them only when a feature guide gives the exact import.
`Preview` means the contract may still change before its feature is released,
and such changes are not treated as breaking until then.

## Application entry points

| Entry point | Status | Use |
| --- | --- | --- |
| `@k2b/cloud` | Supported, server-only | Application declarations, notifications, native `sql` and `redis`, `createSql`, `createRedis`, `connections`, `lazySync`, and `storage` with `parseStorageBucketId`, `DEFAULT_STORAGE_BUCKET_ID` and the `StorageBucketId`, `StorageBucketSummary` and `ObjectStoreErrorCode` types |
| `@k2b/cloud/start` | Supported, server-only | `startPlatform`, `initializePlatform`, and `PlatformStartOptions`; [startup contract](/en/docs/build/platform-start) |
| `@k2b/cloud/server` | Supported, server-only | Hono middleware, validation, actors, results, and access, including `createPermissionContext`, `defineFactLoader`, `defineRule`, `grantRule`, `defineFamily`, `authorizedId`, `Authorized`, `PermissionContext`, `PermissionRule`, and `FactLoader`; see [Permission contexts](/en/docs/identity/permission-context) |
| `@k2b/cloud/services` | Supported, server-only | Feature services named by a capability guide |
| `@k2b/cloud/services/rsql` | Supported, server-only | App-scoped SQLite databases over the installation's shared connection; see [Application databases](/en/docs/platform/application-databases) |
| `@k2b/cloud/shared` | Supported, portable | Shared helpers, including `previewSourceKind` and `PreviewVariant` for [file previews](/en/docs/platform/previews), and `adminAuthorityErrorMessage` for [localized administrator safeguard messages](/en/docs/server/locale-and-time#opt-into-message-catalogs) |
| `@k2b/cloud/shared/account-display` | Supported, portable | `groupDisplayName` and the other account names of `@k2b/cloud/shared`, alone: an island carries only them |
| `@k2b/cloud/shared/format` | Supported, portable | `formatNumber`, `formatDateTime` and the other formatters of `@k2b/cloud/shared`, alone |
| `@k2b/cloud/shared/principal-label` | Supported, portable | `principalLabel` and its messages, alone; the `@k2b/cloud/shared` barrel brings every helper and its libraries |
| `@k2b/cloud/contracts` | Supported | Browser-safe schemas and shared data contracts, including [`AssistantPlaceSchema`](/en/docs/ai/assistant-places) and [`RequestIdentitySchema`](/en/docs/identity/authentication#read-your-current-identity) |
| `@k2b/cloud/browser` | Supported, browser | Typed Hono browser clients |
| `@k2b/cloud/app-key` | Supported, portable | [Ed25519 app-key generation, validation, formatting, and fingerprints](/en/docs/operations/app-keys#use-the-portable-key-format-helpers) |
| `@k2b/cloud/app-proof` | Advanced, server-only | Sign each private Core transmission with `signAppProof`; [runner bridge contract](/en/docs/operations/code-runner#integrate-the-bridge) |
| `@k2b/cloud/events/limits` | Stable, browser-safe | Shared `LIVE_LIMITS` transport budgets; [Live updates](/en/docs/automation/live-updates#publish-a-committed-observation-without-sql) |
| `@k2b/cloud/code/run-token` | Preview, platform-owned | Core-signed attempt tokens; [Code bridge](/en/docs/platform/code-bridge) |
| `@k2b/cloud/code/chat-run-wake` | Preview, platform-owned, server-only | NATS wakeups for the private chat mailbox and replies; [Code bridge](/en/docs/platform/code-bridge#one-off-chat-authority) |
| `@k2b/cloud/code/chat-run` | Preview, platform-owned | Assistant chat-job payloads and tagged value codec; [Code bridge](/en/docs/platform/code-bridge#one-off-chat-authority) |
| `@k2b/cloud/code/runner` | Preview, portable | Strict run/job protocol schemas and lease types; [Code runner](/en/docs/operations/code-runner) |
| `@k2b/cloud/code/file-transport` | Preview, platform-owned, server-only | Private Core file-chunk requests and subscriptions on the process NATS connection; [Code runner](/en/docs/operations/code-runner) |
| `@k2b/cloud/app-pwa` | Supported, server-only | [Paired devices and customer visits](/en/docs/identity/app-pwa-sessions), typed operations, opt-in staff push to registered devices (`registeredDevices`), registration visit summaries and renaming, and their closed router |
| `@k2b/cloud/app-pwa/browser` | Supported, browser | Strict App-PWA QR parsing and fragment clearing |
| `@k2b/ui` | Supported, SolidJS | Portable SolidJS components and interactions; [Calendar](/en/ui/content/calendar) exports the pure `planCalendarSnapshot` planner and lane constants `MONTH_MAX_LANES` and `CALENDAR_TIME_MAX_LANES` for bounded event snapshots |
| `@k2b/ui/text-editor` | Supported, SolidJS | [Markdown editor with editable table cells](/en/ui/input/text-editor); application-injected collaboration |
| `@k2b/ui/text-editor/model` | Supported, portable | Pure Markdown table parsing and minimal source edits for the editor and server actions |
| `@k2b/ui/v2/list-query` | Provisional, portable | [Declared filters, sorts, and groups of a v2 list and their URL](/en/docs/frontend/url-state-and-navigation#declare-a-v2-list-query) |
| `@k2b/editor` | Supported, SolidJS | [Editor, toolbar, bubble menu, and slash menu on shared state](/en/docs/frontend/editor) |
| `@k2b/editor/styles.css` | Supported, Tailwind CSS | [Widget styles and source class scanning](/en/docs/frontend/editor#compose-markdown-extensions) |
| `@k2b/editor/markdown` | Supported, CodeMirror | [Optional Markdown extensions and source parsers](/en/docs/frontend/editor#compose-markdown-extensions) |
| `@k2b/editor/markdown/lib/*` | Supported, portable | Direct source parser imports for server and CLI consumers |
| `@k2b/stdlib` | Supported, portable | Headless utilities, including [exact quantities and money](/en/docs/data/exact-numbers) with `decimal` and `money` |
| `@k2b/stdlib/solid` | Supported, SolidJS | Owner-local queries, mutations, and browser interaction primitives |
| `@k2b/stdlib/finance` | Supported, portable; optional peers | DATEV booking batches, master data and account labels, DATEV XML, SEPA, CAMT and E-Invoices; [standalone finance contract](https://github.com/k2b-dev/cloud/blob/main/packages/stdlib/docs/finance.md#write-and-read-datev-master-data) |
| `@k2b/cloud/ssr` | Supported, server-only | Authenticated, anonymous, minimal, panel, and admin layouts; runtime context; request path; URL filters; `hintOpen` and `markHintSeen` for [one-time hints](/en/docs/frontend/ssr-pages-and-routing#one-time-hints-for-moved-paths); `loadCodeOwnerPages` for [a resource's Code pages](/en/docs/platform/code-page#list-a-resources-code-pages) |
| `@k2b/cloud/workflows` | Supported | Workflow definitions and authoring contracts |
| `@k2b/cloud/ai` | Supported, server-only | AI APIs named by the AI guides |
| `@k2b/cloud/code/events` | Preview, browser-safe | Catch-up and fake-only preview schemas for [Mail Code controls](/en/docs/platform/mail-code-automations#integrate-these-controls) |
| `@k2b/cloud/code` | Preview, platform-owned | [Generate the SDK](/en/docs/platform/code-sdk), [check and bundle versions](/en/docs/platform/code-checker), [test and simulate](/en/docs/platform/test-code) |
| `@k2b/cloud/cli` | Supported | Cloud CLI modules |
| `@k2b/cloud/config` | Supported, server-only | Typed environment registries |

Use the barrels above by default. Use a subpath when the specialized-entry
table below links its feature guide.

Core's app bar administration uses `railShortcuts` from
`@k2b/cloud/services` and the `RailAdminSchema`, `RailAdminInputSchema`,
`RailAccessSchema`, `RailAdminState`, and `RailAdminEntry` contracts from
`@k2b/cloud/contracts`. These are platform-owned. Applications receive the
resolved navigation through `Layout`; see
[Global app bar shortcuts](/en/docs/frontend/layout-and-navigation#provide-global-app-bar-shortcuts).

## Define the application

Import `defineApp()` from the package root:

```ts
import { defineApp } from "@k2b/cloud";
```

The returned application's `ssr` renders pages and exposes `ssr.access` for
browser-route rejections and `ssr.error(c, status, options?)` for terminal HTML
errors. See [SSR pages and routing](/en/docs/frontend/ssr-pages-and-routing).

For an app-owned website, declare `public: true` and add Hono routes to
`app.public`. `app.publicSsr<T>(template)` returns `{ html: HtmlFn<T> }` and
mounts public island assets while keeping one app plugin/build. See
[Public site of an app](/en/docs/build/public-surface).

The root also exports the types bound to an application declaration. This
includes typed settings and notification definitions, and `skill()` with
`AppSkillDefinition` for [Assistant Skills](/en/docs/platform/assistant-skills). Registry, heartbeat, and
runtime-composition exports from the same barrel are platform-owned.

See [Define an application](/en/docs/build/define-app).

`PanelLayout` and `PanelLayoutProps` from `@k2b/cloud/ssr` render an
application's provider page with its request locale and the embedded panel
runtime. See [Panels](/en/docs/platform/panels).

## Handle server requests

The [file preview service](/en/docs/platform/previews) exports `previews`,
`PreviewSourceChanged`, `PreviewSource`, `PreviewReader`, `PreviewReadResult`,
and `PreviewVariant` through `@k2b/cloud/services`. Applications authorize each
read and retry before using the service.

Import request APIs from `@k2b/cloud/server`:

```ts
import {
  type AppContext,
  auth,
  middleware,
  respond,
  v,
} from "@k2b/cloud/server";
```

`PermissionSet<Key>`, `resolvePermissionSet({ accessSubject, ceiling? }, grants)`
and `requirePermission(set, key, minimum, denied?)` provide request/run/batch-local
resource authorization. The resolver returns the opaque set directly; the helper returns
`Result<PermissionLevel>`. Fixed keys are inferred from the grant record. Each value is
an array of `auth.access` UUIDs or a SQL subquery selecting those UUIDs.
See [Resolve one resource](/en/docs/identity/authorization#resolve-one-resource).

This entry point contains Hono context types, middleware, actor helpers,
validation, resource access, and response helpers. `buildMetadata` holds the
Cloud `version` and `release` label of the running application's build, for
example to show the version on a settings page.

For an internal endpoint using signed Cloud invocations, the same barrel exports
`requireInvocation` and `InvocationExpectation`. Supply the expected target app,
operation, and schema hash. The middleware verifies the invocation and resolves
current authority into the request context; the handler must still authorize
access to its domain resources. It does not replace operation idempotency.

A dashboard widget handler reads the size and validated settings the board
asks for with `getWidgetRequest(c)` from the same barrel; see
[Dashboard widgets](/en/docs/platform/dashboard-widgets).

`loadPendingApprovals(c, query)` loads an approval page during SSR from this
entry point. Pass it as `initial` to the shared `Approvals` component.
See [Show approvals in your app](/en/docs/identity/approvals#show-approvals-in-your-app).

For a slow handler, `setRequestTimeout`, `REQUEST_IDLE_TIMEOUT_SECONDS`, and
`REQUEST_IDLE_TIMEOUT_MAX_SECONDS` control the bounded request idle timer;
see [Answer slow requests](/en/docs/server/http#answer-slow-requests).

`getEffectiveGroups` and `getEffectiveGroupIds` accept either `{ userId }` or
`{ serviceAccountId }` and an optional database transaction. The machine form
resolves active standalone/agent membership in local Cloud groups.
`recursiveServiceAccountGroupIdsSubquery` exposes that same authoritative SQL
for bounded machine-recipient queries; it accepts an ID or Bun SQL fragment.
See [Resource authorization](/en/docs/identity/authorization#resolve-the-callers-group-ids)
and [named recipients](/en/docs/identity/authorization#create-and-change-grants)
for the permission, directory, binding, and audience boundaries.
`isRequestCredentialCurrent(c, { oauthAudience })` rechecks the credential that
admitted a continuing request. It does not replace resource authorization.
Studio machine API routes have been retired; see [Studio retirement](/en/docs/operations/studio-retirement).

`ipCountry(ip: string): Promise<IpCountryResult>` and `DBIP_ATTRIBUTION` from
`@k2b/cloud/server` provide a country-only lookup through Core for enrolled
application principals. `IpCountryResult` contains `country`, `available`, and
`attribution`. No additional platform permission is required. Unavailable
lookups return a null country; DB-IP results carry the application's attribution
duty. See [Server country lookups](/en/docs/platform#look-up-a-country-on-the-server).

See [Server APIs](/en/docs/server) for the request path.

`codeOverview` from `@k2b/cloud/server` reads managed resource Code, seven-day
failure summaries and thirty-day run charts for an SSR overview. Its methods
send root viewer credentials only to Core; owner checks remain in canonical
resource readers. `CodeOverviewError` exposes status, code and retry delay so
hosts can restart invalid cursors or retry unavailable reads. Inputs and results use `codeOverviewContracts` from
`@k2b/cloud/contracts`. See [Code overview reads](/en/docs/platform/code-data-model#load-a-code-overview-during-ssr).
The same entry point exports `codeOwnerRead`, the bounded input/data schemas for
the optional `code.ownerRead` management Query binding. See
[managed-owner batches](/en/docs/platform/code-lifecycle#implement-a-managed-owner-batch).
`codeOwnerLookup` from `@k2b/cloud/contracts` supplies the exact schemas for
the optional `code.ownerLookup` Query that resolves short CLI owner references.
See [short owner lookup](/en/docs/platform/code-lifecycle#resolve-a-short-owner-reference).

The widget setting types `WidgetSettingField`, `WidgetSettingsDeclaration`,
`WidgetSettingValue`, and `WidgetSettings`, and the limits
`WIDGET_SETTINGS_MAX_FIELDS`, `WIDGET_SETTING_MAX_OPTIONS`,
`WIDGET_SETTING_TEXT_MAX_LENGTH`, `WIDGET_SETTING_NAME_MAX_LENGTH`,
`WIDGET_ID_MAX_LENGTH`, `WIDGET_KEY_MAX_LENGTH`, `WIDGET_REQUEST_MAX_ENTRIES`,
`WIDGET_REQUEST_MAX_ID_LENGTH`, and `WIDGET_REQUEST_MAX_BYTES` come from
`@k2b/cloud/contracts`; `@k2b/cloud/browser/widgets` re-exports the types. See
[Declare settings](/en/docs/platform/dashboard-widgets#declare-settings).

### Core approval routes

| Route | Use | Guide |
| --- | --- | --- |
| `GET /api/approvals` | List the person's waiting requests; filter by `app` and `link`; paginate with `cursor` | [Approval routes](/en/docs/identity/approvals#approval-routes) |
| `GET /api/approvals/counts` | Read total and per-app open counts | [Approval routes](/en/docs/identity/approvals#approval-routes) |
| `GET /api/approvals/:id/content` | Read the complete pending snapshot | [Approval readers](/en/docs/identity/approvals#approval-routes) |
| `GET /api/approvals/conversations/:conversationId/turns/:turnId/reviews/:callId` | Read an owned historical review snapshot | [Approval readers](/en/docs/identity/approvals#approval-routes) |
| `POST /api/approvals/:id/decision` | Approve or reject; continue a waiting chat or atomically record a Code-version decision | [Approval routes](/en/docs/identity/approvals#approval-routes) |

These routes require a user-backed actor.

## Use platform services

Code outside an HTTP request uses asynchronous feature services:

```ts
import { logger } from "@k2b/cloud/services";

const log = logger("inventory");
log.info("Import completed", { itemCount: 42 });
```

Use the capability guide to choose the narrow API:

- [Background work](/en/docs/automation/lifecycle-background-work#detach-shared-work-from-a-request): `withoutRequestSql(run)` from `@k2b/cloud/services` detaches the inherited HTTP SQL acquisition scope for shared promises or owned timers; owners still supply the work's limits and lifecycle.
- [Lease renewal](/en/docs/automation/lifecycle-background-work#renew-a-lease-while-work-finishes): `startRuntimeHeartbeat()` from `@k2b/cloud/services` renews the lease of work in flight through request disconnect and maintenance draining; the owner stops it when the work finishes.
- [Retained service-account authority](/en/docs/identity/authentication#retain-service-account-authority): `isServiceAccountOAuthAuthorityCurrent` from `@k2b/cloud/services` revalidates protected OAuth references before domain authorization.
- [Schedulers](/en/docs/automation/schedulers): `SyncScheduleView` from `@k2b/cloud/services` describes valid fleet schedule rows with a string `nextRunAt`; `SyncScheduleProblemView` describes invalid stored definitions returned separately in `invalidSchedules`.
- [Settings](/en/docs/platform/settings): `SettingUnreadableError`, `SettingRead`, and `StoredSettingState` from `@k2b/cloud/services`; `app.settings.read()` reports stored state before a partial update.
- [Saved maps](/en/docs/platform/saved-map-documents): `GeoDocumentSchema`, pin/link schemas and `serializeGeoDocument` from `@k2b/cloud/geo/document` save Geo results and complete routes as Notebook blocks.
- [Places and maps](/en/docs/platform/places-and-maps): `geoClient` from `@k2b/cloud/server` calls Core with a `CapabilityCaller`; `geoContract`, `geoRouteContract`, geo input/result schemas, route plans/updates, and provenance types come from `@k2b/cloud/contracts`.
- [Object store](/en/docs/platform/object-store): `storage` from `@k2b/cloud/services` supplies app-bound private documents and permanent public image URLs.
- [One-time links](/en/docs/identity/one-time-links): `links.create(input, { tx }?)`, `links.peek(token, { purpose }, { tx }?)`, and `links.redeem(token, { purpose }, { tx }?)` from `@k2b/cloud/services` share single-use credentials within an application package; synchronous `appKey(name): string` from `@k2b/cloud/server` derives app-specific signing keys.
- [Outgoing mail](/en/docs/platform/outgoing-mail): `mail.profiles()`, `mail.send()`, `mail.enqueue()`, `mail.list()`, `mail.readableApps()`, and audited `mail.content(id, context)` from `@k2b/cloud/services`, with mail contracts and `PlatformPermission` from `@k2b/cloud/contracts`.
- [Notifications](/en/docs/platform/notifications)
- [Logging](/en/docs/platform/logging): `logger()` and `redactSensitivePath()` for safe request-path logging.
- [App capabilities](/en/docs/platform/capabilities): `cloudResourceHref(ref)` from `@k2b/cloud/contracts` and `cloudResourceUrl(ctx, ref)` from `@k2b/cloud/cli` supply [resource permalinks](/en/docs/platform/capabilities#resource-links).
- [Background mandates](/en/docs/identity/background-mandates): `CapabilityGrant`, `MandateGrant`, `CodeVersionMandateBinding` and `CODE_VERSION_MANDATE_WORKLOAD_TYPE` from `@k2b/cloud/services` define durable operation/target grants and per-version bindings; `sendAppRequest` from `@k2b/cloud/services/identity` signs final worker requests to Core, with legacy workload credentials retained for this release.
- [Resource types and discussions](/en/docs/platform/resource-types-and-discussions): `resolveResourceReaders` and `ResourceReader` from `@k2b/cloud/services/identity` resolve current account subjects and resource bindings for provider-owned reader checks.
- [Universal search](/en/docs/platform/search)
- [Document extraction](/en/docs/platform/document-extraction)
- [Secrets and persistent state](/en/docs/data/secrets-and-persistent-state#call-a-public-https-address): `requestPublicHttps()` for server-side requests to a URL that a person, an administrator, or remote content chooses; `resolvePublicNetworkAddresses()`, `NetworkTargetBlockedError`, and `pinnedNetworkLookup()` from `@k2b/cloud/services/network-security` for other transports.
- [Specialized outbound transports](/en/docs/data/secrets-and-persistent-state#call-a-public-https-address): `withNetworkDeadline()`, `awaitNetworkOperation()` and `readNetworkResponse()` from `@k2b/cloud/services/network-transport` share cancellation and close completed HTTP requests. Callers still validate and pin every target through the network guard.
- [Operator-approved internal targets](/en/docs/data/secrets-and-persistent-state#allow-operator-approved-internal-targets): `createAllowedNetworkFetch(allowlist, { lookup?, resolve?, request? }?)` from `@k2b/cloud/services` supplies a fetch-compatible streaming HTTP/HTTPS transport: it refuses URL user information, resolves once, pins the connection without proxies, preserves Host/TLS identity and repeated response headers, and propagates guard refusals. Redirects are never followed (`redirect: "error"` rejects a 3xx; other modes return it); non-identity encoding is rejected. Request normalization supports streaming bodies; the real `Response` streams until completion or cancellation. Signals cover lookup through response streaming, and callers own timeouts, limits and retries. Other internal transports use `resolveAllowedNetworkAddresses(hostname, allowlist, lookup?, port?)` from the same entry point with a `NetworkAllowlist` parsed by `parseNetworkAllowlist()` or `parseNetworkAllowlistEnv(variable, entries)` (errors name the env variable) from `@k2b/cloud/shared`; `isAllowlistedNetworkAddress()` there matches IP networks without DNS. Entries come from the application's operator-controlled env registry, or Pulse's Cloud-admin-managed per-base targets: exact host names, strict IPv4/IPv6, or canonical CIDRs. `host:port` and `[ipv6]:port` restrict hosts/IPs to one port (1–65535, no leading zeros); bare entries cover every port, and CIDRs cannot carry a port. Without a supplied port, only bare entries apply; the HTTP transport supplies the URL's effective port. `NetworkAllowlist.hostPorts` is optional for existing callers. Host entries trust all validated answers; reserved names require a host entry. IPv4-mapped IPv6 also matches IPv4 networks; NAT64 and other embeddings require IPv6 entries. Failed or empty lookups still refuse. `isNetworkTargetBlocked(hostname, allowlist, { resolve?, timeoutMs?, port? })` from `@k2b/cloud/services/network-security` and `@k2b/cloud/services` supplies a save-time hint: only policy refusals return `true`; lookup failures and the default five-second timeout return `false`. Every request still rechecks and pins its target.

Raw stores, runtime starters, gateway telemetry, migrations, and platform
composition helpers from the same barrel are maintainer APIs unless a guide
names them.

`appDetails(appId, { authority, locale? })` from `@k2b/cloud/services` is a
Core-owned administration read, not an application service for third-party apps.
Its HTTP route is
`GET /api/app-events/apps/:appId`; `AppDetailsSchema` and `AppDetails` from
`@k2b/cloud/contracts` describe the response. It returns `null` (HTTP 404) for
an unknown app and requires administrator authority on both paths. See
[Inspect readiness and failures](/en/docs/operations/app-events#inspect-readiness-and-failures)
for fields, offline behavior and bounds.

`canReadAppAdministration(authority)` from `@k2b/cloud/services` authorizes
Core administration metadata with the current person's administrator role and
OAuth `read` or `admin`. It grants no app use or repair. `canRepairAppAccess`
retains explicit `admin` scope for OAuth repair operations. Both helpers expect
request authority from Cloud authentication; do not cache role decisions.

`appAdminFacts(authority, appIds)` and `AppAdminFacts` from `@k2b/cloud/services`
provide Core's administrator-only batch summary for up to 500 input app IDs.
Each distinct ID receives persisted grant-entry counts (not expanded group membership) and effective managers,
key and workload-token counts, active subscriptions, non-retired event
declarations, active notification kinds, and failed or waiting deliveries.
Credential counts exclude revoked or expired credentials from `active`,
independently of account status; key revocation takes precedence over expiry.
Account status comes from the oldest app-bound account. Missing access state
and grants yield `access: null`; other missing counts are zero. `firstKnownAt`
is the earliest app-bound account, credential, grant creation, or access
configuration timestamp available in Core; an unconfigured empty access state
has no timestamp. Waiting deliveries are `pending` or `retrying`; failures are
`failed`, matching `appDetails`. The service throws `AppAccessManagementError`
with status 403 for missing administration authority or 400 for more than 500
input IDs, including duplicates. This is a platform administration read, not an application API.

`linuxIdentities` is a platform-owned administration service from this barrel.
It checks administrator access on reads and writes. See
[Linux identities](/en/docs/operations/linux-identities) for configuration,
explicit provisioning, and the compatible FreeIPA mirror.

`accountIdentities` is the supported application read service for the acting
user, effective groups, provider availability and administrator-only paginated
identity inventories. It does not allocate identities or track filesystems.
See [Account administration API](/en/docs/reference/account-administration)
for actor requirements and the limits of Cloud's FreeIPA inventory.
For automatic home provisioning, the trusted server-only `provisioningUsers`
projection and `provisioningIdentity` live check are documented under
[application event operations](/en/docs/operations/app-events#check-files-home-provisioning).

`serviceAccountUsesOwnGrants` and `serviceAccountMayHoldCredentials` separate
resource-grant resolution from credential eligibility. Code accounts have only
the first property; see [Service accounts](/en/docs/identity/service-accounts#code-accounts).

`readAccountCategoryPolicy` supplies server-side presentation settings;
`isAccountCategoryAllowed` and the per-account `isAccountAllowed` are for
platform-owned credential eligibility checks, not application resource
authorization. The browser-safe contracts barrel
exports `AccountCategory`, `AccountCategoryPolicySchema`, `accountCategory`
and `accountCategoryLabel`. See
[Account types](/en/docs/operations/account-categories) for their use.

The platform-owned `@k2b/cloud/code` entry exports `CodeCheckResultSchema`
and the remote form of `CodeCheckHost`. It also exports `CODE_BOUND_CHAT_ID`
(`"bound-chat"`), the personal SDK chat handle's reserved destination; see
[Write to Gustav](/en/docs/platform/code-sdk#write-to-your-gustav-chat).
Core consumers use
`createCodeCheckRequest`, `createRunnerCodeCheckHost`, and
`createRunnerCodeTestingHost` from `packages/core/src/code/index.ts`; see
[Code checker](/en/docs/platform/code-checker#use-the-core-runner-host) and
[Test Code](/en/docs/platform/test-code#connect-cli-and-gustav-adapters).
`@k2b/cloud/code/runner` exports `RunnerJobProofSchema`,
`RunnerJobLeaseSchema`, `RunnerJobResultSchema`, `RunnerJobCompleteSchema`
and their job proof/lease/result types. These are private runner transport
contracts, not author-callable capabilities.

The contracts barrel exports `CodeCheckedVersionManifestSchema`,
`CodeCheckedVersionManifest`, `CodeAutomationTitleSchema`, `CodeVersionPermissionSchema`, `CODE_POLICY_ROWS`,
`CodePolicyRowSchema` and `CodePolicyManifestSchema` for the checker and Core's
version lifecycle. See [Code versions and approval](/en/docs/platform/code-versions).
`codeOwnerPages`, `CodeOwnerPages` and `CODE_LIST_MAX_ITEMS` describe the bounded
[owner-page navigation read](/en/docs/platform/code-page#list-a-resources-code-pages).
The contracts barrel also exports `CodeVersionReadModelSchema`,
`CodeRunReadModelSchema`, `CodeActivityReadModelSchema`, their inferred types and
`codeReadModelContracts`. Core provides `loadCodeSourceTab`, `codeSourceTabContract`, `CodeSourceTab`, `loadCodeVersionReadModel`,
`loadCodeRunReadModel` and `loadCodeActivityReadModel`; see
[Code in words](/en/docs/platform/code-read-model). `@k2b/cloud/code` exports
`CodeTestDifferenceSchema`, `codeTestDifference` and `visitCronDaySlots` for
platform-owned bounded test evidence and schedule previews.
These schemas describe evidence; they grant no execution or resource access.
`CodeSecretBindingSchema`, `CodeSecretVersionBindingSchema`, `CodeSecretNameSchema`,
`CodeHttpRequestSchema`, `CodeHttpResultSchema`, `CodeInternetOriginSchema`,
`CodeInternetOriginsSchema` and their types describe
[Code secrets](/en/docs/platform/code-secrets) and the HTTP bridge.
`codeSecretPlaceholder`, `codeSecretHeaderAllowed` and `codeSecretPathAllowed`
supply the shared header-marker and destination grammar. The services barrel
exports `PurposeSecretRoots` and `purposeSecretCipher` for purpose-separated
encryption and root migration.

The contracts barrel also exports the versioned app-approval input schemas,
signing-message helpers and protocol limits for independent authenticator
clients. Action approval schemas, `APP_ACTION_LIMITS`, and the Action digest
helpers support the signed `inbox`, `action`, and `act` commands.
`appApproval`, `readAppApprovalConfig` and the `AppTerminalLogins` hook type in
the services barrel are Core-owned maintainer surfaces, not general application
authentication. Use the
[app approval HTTP contract](/en/docs/operations/app-approval) for external clients.

For [resource discussions](/en/docs/platform/resource-types-and-discussions),
`CloudResourceReaderViewSchema`, `ResourcePrincipalSchema`,
`ResourceReadableInputSchema`, `ResourceReadableDataSchema`,
`ResourceManagersInputSchema`, `ResourceManagersDataSchema`,
`ResourceActivityEventSchema`, the `Discussion*Schema` values,
`typeViewIssues`, `discussionsIssues`, and `discussionContainersPageIssues`
come from `@k2b/cloud/contracts`.
`discussionProviders`, `readResourcePrincipals`, `listResourceManagers`, and `ResourceReaderRateLimited` come from
`@k2b/cloud/capabilities/server`; `assertResourceView` and
`assertDiscussionContainersPage` come from `@k2b/cloud/capabilities/testing`. The generated Query's context is
`CapabilityAppExecutionContext`.

For [message drafts](/en/docs/platform/message-drafts), `@k2b/cloud/contracts`
exports `messageDrafts`, `MESSAGE_DRAFT_FUNCTIONS`, `messageDraftsIssues`, the
`MessageDraft*Schema` values and matching types, and the `MESSAGE_DRAFT_*` limits.
`messageDraftProviders` and `MessageDraftProvider` come from
`@k2b/cloud/capabilities/server`.

For [calendar sources](/en/docs/platform/calendar-sources), `calendarSource`,
`calendarSourceIssues`, the `Calendar*Schema` values and matching types describe
readable calendars, events, deadlines, busy periods, and reserved versioned writes.
`projectCalendarItem` and `projectCalendarDescriptor` retain only known fields.
`CALENDAR_SOURCE_MAX_RANGE_MS`, `CALENDAR_SOURCE_PAGE_LIMIT`,
`CALENDAR_VERSION_CONFLICT`, and `CALENDAR_VIEW_MAX_RANGE_MS` expose the public
range, page, and stale-write contracts. `CalendarViewRangeSchema`,
`CalendarSourceErrorSchema`, `CalendarSourceStateSchema`,
`CalendarSourceSummarySchema`, `CalendarSourceListEntrySchema`, and
`CalendarReadResultSchema` describe bounded aggregate reads.

For [matching files](/en/docs/platform/file-providers#offer-matching-files),
`@k2b/cloud/contracts` exports `FileProviderContext`, `FileProviderContextSchema`,
`FileProviderContextListInputSchema`, `FILE_PROVIDER_CONTEXT_MAX_REFS`,
`fileProviderContextList`, and `fileProviderAcceptsContext`. The existing base
file-provider contract stays unchanged.

## Share types with the browser

Export the Hono router type from the server. Use it with the browser client.

```ts
import { api } from "@k2b/cloud/browser";
import type { InventoryApi } from "../server";

export const inventoryApi = api.create<InventoryApi>({
  baseUrl: "/api/inventory",
});
```

See [Browser clients and mutations](/en/docs/frontend/browser-clients-and-mutations).

Use `query` and `mutation` from `@k2b/stdlib/solid` for owner-local reads and
user-initiated writes. See
[Server-backed state](/en/docs/frontend/server-backed-island-state).

The `clipboard`, `copyToClipboard`, `url`, and `isImageUrl` exports are utility
helpers outside the documented typed-client contract. Do not choose them as
application APIs unless a guide names them.

The platform-owned alarm service `aiWakeups`, `AiWakeupError`,
and `AiWakeupBudgetCheck` / `AiWakeupBudgetError` come
from `@k2b/cloud/ai`. Its `AiWakeup*` schemas, types and `AI_WAKEUP_*` limits
support the [scheduled chat message contract](/en/docs/ai/chat-alarms).
`@k2b/cloud/ai/browser` exports the `AiWakeup`, `AiWakeupEvent`,
`AiWakeupInput`, `AiWakeupNoteSource` and `AiWakeupPatch` types without server dependencies.
`enqueueAiChatSend` from `@k2b/cloud/ai/runtime` is the shared transactional
queue-and-receipt helper for platform send admission and the existing scheduler.
`markAiWakeupMissed` is a host admission helper on `@k2b/cloud/ai/runtime`.
`AiConversationCreationError` from the same entrypoint identifies conflicting or
unavailable chat-creation receipts and unavailable Projects; see
[Empty-chat creation](/en/docs/ai/chat-runtime-and-streaming#idempotent-empty-chat-creation).

## Mixed barrels

Some barrels serve more than one audience. Use this boundary instead of
inferring support from autocomplete.

| Entry point | Application surface | Other exports |
| --- | --- | --- |
| `@k2b/cloud` | `defineApp`, `appAccess`, declaration types, typed notifications | Registry, heartbeat, and runtime composition are platform-owned |
| `@k2b/cloud/services` | Feature services used by capability guides | Raw stores, lifecycle starters, gateway telemetry, and migrations are maintainer APIs |
| `@k2b/cloud/ai` | `getLiveDictationStatus` with `LiveDictationStatus` for [live dictation availability](/en/docs/ai/live-dictation); [`runAiDecision` with typed probability answers](/en/docs/ai/structured-and-background-ai#ask-typed-decision-questions), structured model calls, durable application tasks through `runApplicationAiTask`, `releaseApplicationAiTask`, `listUnreleasedApplicationAiTaskSources`, and [`deleteApplicationAiTasks`](/en/docs/ai/structured-and-background-ai#reuse-durable-ai-from-an-application-job), local tools, and `listAiOpenQuestions` with `AiOpenQuestion` / `AiOpenQuestions` for [personal chat overviews](/en/docs/ai/chat-runtime-and-streaming#list-the-persons-open-questions) | Conversation stores, migrations, workers, maintenance helpers, and [`runPlaceProvider`](/en/docs/ai/assistant-places#platform-provider-dispatch) are platform-owned |
| `@k2b/cloud/browser` | Typed Hono client factory | Utility helpers are outside the documented typed-client contract |
| `@k2b/cloud/shared` | Cloud-specific helpers named by feature guides; `workflowEffectKey(runId, stepKey)` preserves existing durable effect identities without loading the engine | Generic utility re-exports are compatibility-only |
| `@k2b/cloud/code` | Preview SDK generation, checking and hosting | Generated `@sdk` modules run in Code; the generator and host controls are platform-owned |
| `@k2b/cloud/cli` | APIs for application CLI modules | Built-in account, application, and admin modules are platform-owned |

For theme-aware server work, `readThemeFromCookieHeader()` returns a resolved
`CloudTheme` (`light` or `dark`); for Automatic it is a best-effort hint that
can be stale. `readThemePreferenceFromCookieHeader()`
returns a `CloudThemePreference` (`light`, `dark`, or `system`). Both readers
and types come from `@k2b/cloud/shared`. See
[Follow the person's theme](/en/docs/frontend/styling-and-accessibility#follow-the-persons-theme).

`@k2b/cloud/config` exports the platform `env` registry and `defineEnv()` for
application registries. Set `secretFile: true` on a secret entry to allow its
`NAME_FILE` alternative. `envSource(registry, name)` reports `"env"`, `"alias"`,
`"file"`, `"default"` or `"unset"` without evaluating default factories. See
[Runtime configuration](/en/docs/operations/runtime-configuration#declare-an-application-secret)
for file validation, empty-value rules and an application example.

### Render Markdown for email

Use `markdown.renderSync(source, { links: "plain", output: "email" })` from
`@k2b/cloud/shared` to produce HTML for an email renderer. `markdown.render`
accepts the same options. The email output keeps GFM strikethrough and places
column alignment on table headers and cells as `align` attributes. Table
formulas and math render as literal source without evaluation. It needs no
Cloud table styles or formula widgets.

```ts
import { markdown, sanitizeEmailHtml } from "@k2b/cloud/shared";

const html = sanitizeEmailHtml(
  markdown.renderSync("~~Previous price~~\n\n| Amount |\n| ---: |\n| =1+2 |", {
    links: "plain",
    output: "email",
  }),
);
```

Apply the email sanitizer and your email styling before delivery. The Mail
application uses this rendering mode for previews, signatures, provider draft
copies, and outgoing messages. Its mailbox CSS may override column alignment. Omitting
`output` keeps the existing Cloud rendering, including computed table
formulas; `links: "plain"` alone does not disable formula evaluation.

### Render math in the browser

On the server, `markdown.render()` and `markdown.renderSync()` render `$…$`,
`$$…$$`, and `math` fences with KaTeX right away. In the browser, KaTeX loads
only when content has math. Until it arrives, each formula's LaTeX source
stands at its place. A render inside a Solid memo or JSX expression runs again
by itself once KaTeX has loaded and then returns the same HTML as the server.
While a server-rendered page hydrates, it keeps the server's formulas. Render
Markdown that can contain math in a reactive scope.

### Evaluate Markdown table cells

Import `evaluateTableCell(row, column, context)` and `EvalResult` from
`@k2b/cloud/shared` when a chart or another derived view must use the same
values as a Markdown table. Row and column indices are zero-based. The context
contains `headers`, raw `rows`, `currentRow`, and `currentCol`.
These exports use the formula engine from `@k2b/editor/formula`.

```ts
import { evaluateTableCell } from "@k2b/cloud/shared";

const context = { headers: ["Amount"], rows: [["+1.2e2"]], currentRow: 0, currentCol: 0 };
const result = evaluateTableCell(0, 0, context); // { kind: "ok", value: 120 }
```

A plain cell becomes a number only when its whole text is one decimal number,
including optional sign and exponent. Dates stay text. Formula cells return
the evaluated value or a structured error. Check `result.kind` before using its
value. Use `isTotalRow(row)` from the same entry point to omit total rows from
a derived chart while keeping the full table in the evaluation context.

## Specialized entry points

View readers and types are exported from `@k2b/cloud/ai/browser` and
`@k2b/cloud/ai`: `CloudAiChartView`, `CloudAiGroupView`, `CloudAiTableView`,
`CloudAiExplorerView`, `CloudAiExplorerRequest`,
`CloudAiStatsView`, `CloudAiDetailsView`, `CloudAiViewReference`,
`CloudAiView`, `CloudAiViewSummary`, `CloudAiViewSummarySchema`,
`parseCloudAiView`, `checkCloudAiView`, `cloudAiViewSummary`, `cloudAiViewTable`,
`cloudAiStatsTiles`, `cloudAiDetailsRows`,
`cloudAiTableTsv`, `isAiViewFile`, `isAiViewPath`, `parseCloudAiChartToolView`,
`cloudAiExplorerControls` and `cloudAiExplorerState`,
plus the view directory, suffix, byte and table limits. Both entry points expose
`CLOUD_AI_STATS_MAX_ITEMS` (6), `CLOUD_AI_GROUP_MAX_CHARTS` (6), `CLOUD_AI_VIEW_MAX_MARKS` (3,840),
`CLOUD_AI_CHART_MAX_SERIES` (8), `CLOUD_AI_CHART_MAX_VALUES` (480),
`CloudAiChartInput`, `CloudAiChartInputSchema`, `parseCloudAiChartInput`,
`cloudAiChartSchema`, `cloudAiAppChartSchema`, `cloudAiNumberFormatSchema`,
`cloudAiFormatSchema` and `CloudAiNumberFormat`, `CloudAiDateFormat`,
`CloudAiFormat`. `cloudAiAppChartSchema` reads the same chart input for apps
without the chat's size and fit limits; missing or non-finite data values
become `NaN`, which the renderer leaves out.
Server integrations save run results with `createAiConversationView` and receive
`AiViewInvalidError` for invalid specs. See
[Tools and approvals](/en/docs/ai/tools-and-approvals) for validation and groups.

The portable chart schemas and rendering helpers are implemented in
`@k2b/editor/charts`; the existing Cloud exports remain available. Cloud owns
AI validation and size limits.

Custom chart hosts use browser exports `cloudAiChartRenderOptions`,
`cloudAiChartLegend`, `cloudAiChartRows`, `cloudAiChartTable`, `cloudAiChartTooltip`,
`cloudAiChartMarkKey`, `cloudAiChartReferenceMark`, `cloudAiChartXValueFormat`,
`cloudAiNumberFormatters`, `cloudAiChartMarks` and `chartDrawingIssue`, with
`CloudAiChartColumn`, `CloudAiChartRow` and `CloudAiChartTable`. These map
validated chart input to rendering, legend, comparison marks and locale-formatted
rows; `cloudAiChartTooltip(columns, row)` turns a row into the tooltip the chat
shows, so every host tells the same story. A chart's optional
`tooltip: {label?, format?}` names and formats the value in tooltips and table
rows; axes keep their own formats. `ChartExplorer`
from `@k2b/ui` accepts `legend` entries typed as `ChartLegendEntry`
(`{label, color, style?, reference?}`) for a wrapping legend inside its fixed
height; see [Chart presentation and controls](/en/ui/content/charts#chart-presentation-and-controls).

`@k2b/cloud/ai` exposes `AiTaskRequestSchema`, `AiTaskRequest`,
`AiTaskRequestInput`, `AI_TASK_REQUEST_MAX_BYTES`, `assertAiTaskRequestSize`,
and `executeAiTask` for bounded text generation,
classification, and extraction. The schema and types are also available from
`@k2b/cloud/ai/browser`. See [Structured and background AI](/en/docs/ai/structured-and-background-ai)
for execution, model access, and usage accounting.

| Entry point | Status | Use | Guide |
| --- | --- | --- | --- |
| `@k2b/cloud/descriptions` | Supported, SolidJS | `DescriptionPanel` draws a portable chart description or a Cloud block (`stats`, `table`, `details`, `budget`, `balance`, `flow`) in the `@k2b/ui` dashboard frame with every state; `DescriptionBlockPreview`, `resolveDescription`, `formatDescriptionNumber` | [Dashboards from descriptions](/en/docs/frontend/dashboards) |
| `@k2b/cloud/geo/ui` | Supported, SolidJS | `CloudMap`, `CloudMapAttribution` and `CloudMapProps` for budgeted maps and browser snapshots; `AddressAutocomplete` for forms; `geoNavigationHref` and `geoNavigationPlatform` for navigation links | [Places and maps](/en/docs/platform/places-and-maps) |
| `@k2b/cloud/geo/document` | Supported, browser and server | Validate and serialize saved maps, linked pins and complete routes | [Saved maps](/en/docs/platform/saved-map-documents) |
| `@k2b/cloud/shared-text` | Supported, server-only | Retained text logs, `createSharedTextRoom`, `SharedTextRoomAdapter`, room `freeze`/`thaw`/`closeDocument` and snapshot `flushNow` | [Shared text documents](/en/docs/data/shared-text-documents) |
| `@k2b/cloud/browser/shared-text` | Supported, browser | Shared provider, `openSharedTextDocument`, lazy rebase helpers, offline storage, action history and anchored table transport | [Shared text documents](/en/docs/data/shared-text-documents) |
| `@k2b/cloud/browser/session` | Supported, browser | Sign out with cross-tab offline-document cleanup | [Offline documents](/en/docs/data/shared-text-documents#keep-unconfirmed-input-on-the-device) |
| `@k2b/cloud/browser/user-storage` | Supported, browser | `signOutGeneration`: the browser's sign-out generation, for data of no account that must not outlive a sign-out; the account namespace and epoch keys | [Offline documents](/en/docs/data/shared-text-documents#keep-unconfirmed-input-on-the-device) |
| `@k2b/cloud/ai/browser` | Supported, client | Use `CloudAiPresentedResourceSchema` / `CloudAiPresentedResource` for authorized resource cards; use `createLiveDictationSource` and its `DictationSource` / `DictationSession` / `DictationEvent` / `DictationDevice` / `DictationErrorCode` types for [live dictation](/en/docs/ai/live-dictation); launch Assistant drafts; use `AiQueuedMessage`, `AiMessageOrigin`, their schemas, `AiSendQueuedMessageResult`, and `AiQueueLiveEvent` for queued messages; use SSE parsing, attachment helpers, and client-tool input and output schemas in browser or CLI clients | [Chat and streaming](/en/docs/ai/chat-runtime-and-streaming) |
| `@k2b/cloud/ai/solid` | Supported, browser | AI chat controller over the conversation SSE stream | [Chat interface](/en/docs/ai/chat-interface) |
| `@k2b/cloud/ai/tools` | Advanced, server-only | Mount Cloud's standard agent-tool factories, including document-aware `read_file` and conversation-file `markdown_to_pdf` and `html_to_pdf` | [Files and Projects](/en/docs/ai/files-projects-and-personalization) |
| `@k2b/cloud/ai/ui` | Supported, SolidJS | Shared AI chat components, including completion activities on the first frame | [Chat interface](/en/docs/ai/chat-interface) |
| `@k2b/cloud/ai/v2` | Provisional, SolidJS | `AiModelField`, a model setting such as a Project's default, for pages built with `@k2b/ui/v2`: v2 `Field` and `Select`, the chosen class's subtitle or unavailable reason as its hint; `aiMessageDialogs`, the v2 dialogs of a message's actions for `AiChatActions.messageDialogs` | [Set a model outside the composer](/en/docs/ai/chat-interface#set-a-model-outside-the-composer) |
| `@k2b/cloud/ai/testing` | Supported, tests | `aiQuestionFixtures` demo questions (German and English, fixed times; the data may change in any release) and `aiOpenQuestionFixture`, a question as `listAiOpenQuestions` presents it from a tool block | [Chat and streaming](/en/docs/ai/chat-runtime-and-streaming#list-the-persons-open-questions) |
| `@k2b/cloud/ai/live` | Supported, server-only | `aiLive`: the cursor of AI live updates for server-rendered state; Core mounts its socket | [Chat and streaming](/en/docs/ai/chat-runtime-and-streaming#ai-live-updates) |
| `@k2b/cloud/ai/live-events` | Supported, browser and server | `AiInvalidationSchema` and `AI_INVALIDATION_DOMAINS`, the data of AI live updates | [Chat and streaming](/en/docs/ai/chat-runtime-and-streaming#ai-live-updates) |
| `@k2b/cloud/ai/question-text` | Platform-owned, browser and server | The plain-text form of an Assistant question (`approvalCard`, `actionCardText`, `actionQuestionLines`) that `cld`, notifications, and Cloud Login show | [Tools and approvals](/en/docs/ai/tools-and-approvals) |
| `@k2b/cloud/maintenance-game` | Platform-owned, browser source | The waiting game the gateway maintenance page inlines and the generic 404 and 5xx pages load, with its message catalog and the rule which error pages may offer it | [Maintenance mode](/en/docs/operations/maintenance-mode) |
| `@k2b/cloud/ai/app-frame` | Platform-owned, browser/runner | Lightweight chart, native-view and text-AI contracts for the chat SDK, without the full `ai/browser` entrypoint | [Studio retirement](/en/docs/operations/studio-retirement) |
| `@k2b/cloud/ai/runtime` | Platform-owned, server-only | Core-owned conversation runtime, turn submission and transactional background message delivery | [Chat and streaming](/en/docs/ai/chat-runtime-and-streaming) |
| `@k2b/cloud/ai/server` | Supported, server-only | Load place state with `loadPlaceAssistant(c, scope)` and `PlaceAssistantState`; read current resource summaries/routes with `readAiResourcePresentations`, `AI_RESOURCE_PRESENTATION_LIMIT`, `AI_RESOURCE_PRESENTATION_TIMEOUT_MS` and `CloudAiPresentedResource` | [Assistant at a place](/en/docs/ai/assistant-places) |
| `@k2b/cloud/ai/admin` | Platform-owned, server-only | AI usage accounting, model access, and masked request-header names for administration | [Models and providers](/en/docs/ai/models-and-providers), [Observability](/en/docs/operations/observability) |
| `@k2b/cloud/account/ui` | Supported, SolidJS | Cloud account selectors and avatars | [Building blocks](/en/docs/building-blocks) |
| `@k2b/cloud/services/approvals` | Platform-owned, server-only | `ApprovalKind`, `CodeVersionApprovalRequestInput`, `request`, `decide`, `registerApprovalDecisionHandler`, `ApprovalDecisionConflictError`, and recipient-aware lists for independent Code reviews | [Code-version approvals](/en/docs/identity/approvals#code-version-approvals) |
| `@k2b/cloud/approvals/ui` | Supported, SolidJS | `Approvals`, `ApprovalsNavStatus`, and `approvalNavCount` for open Action requests; `ApprovalFrame`, the one look of every approval, which Code versions and admin reviews fill; `ApprovalDetails` for an app's own confirmation | [Action approvals](/en/docs/identity/approvals#show-approvals-in-your-app), [Cloud approvals](/en/ui/cloud/approvals) |
| `@k2b/cloud/approvals/frame` | Supported, SolidJS | `ApprovalFrame` and its types without the list or proposal renderer | [Action approvals](/en/docs/ai/tools-and-approvals) |
| `@k2b/cloud/approvals/list` | Supported, SolidJS | Default `Approvals` and `ApprovalsProps` | [Action approvals](/en/docs/ai/tools-and-approvals) |
| `@k2b/cloud/approvals/navigation` | Supported, SolidJS | Default `ApprovalsNavStatus` and `approvalNavCount` | [Action approvals](/en/docs/ai/tools-and-approvals) |
| `@k2b/cloud/blocks` | Supported, browser and server | The block view contract of capability results, approval details and search previews: `BlockViewSchema`, `bindView`, `validateBlocks`, `ViewFormSchema`, `ViewFormFieldSchema`, `checkFormValues`, `FORM_ERROR_KEY`, `formInput`, `blocksText`, `blocksSummary` and the bounded limits | [Capability views](/en/docs/platform/capability-views) |
| `@k2b/cloud/blocks/ui` | Supported, SolidJS | `BlockTree`, the one renderer of capability views, approval details, search previews and Code pages, and `WidgetBlockTree` for a dashboard tile | [Capability views](/en/docs/platform/capability-views) |
| `@k2b/cloud/code/ui` | Supported, SolidJS | `FeatCodeMark` and `FEAT_CODE_NAME`, the feat/code brand for every place that shows Code | [Code page](/en/docs/platform/code-page#show-the-featcode-brand) |
| `@k2b/cloud/code/feat-code.svg` | Supported, asset | The feat/code sign as a favicon or app icon that follows the light or dark color scheme | [Code page](/en/docs/platform/code-page#show-the-featcode-brand) |
| `@k2b/cloud/access/members` | Supported | `accessMemberEntries` turns a resource's `AccessMember` list into `DetailAccess` rows in the words of the access dialog, without loading the access dialog's controls | [Detail panels](/en/docs/frontend/detail-panels) |
| `@k2b/cloud/access/ui` | Supported, SolidJS | Cloud permission and resource-key controls; `principalLabel` for localized principal names (also in `@k2b/cloud/shared`); `isManagerEntry` and `ManagerCandidate` for paged grant lists; `codeSharing` for a Code's editors and readers; `ServiceAccountSection` with `AccessRowFrame`, `AccessRowControls`, `AccessLevelMenu`, `serviceAccountLine` and `serviceAccountLevels` for the access dialog's Service accounts section beside additional grant fields; `ServiceAccountLookup` for the add button and handle field alone | [Resource API keys](/en/docs/identity/resource-api-keys), [Last manager](/en/docs/identity/authorization#show-the-last-manager), [Code with access](/en/docs/identity/authorization#code-with-access) |
| `@k2b/cloud/access/v2` | Provisional, SolidJS | `openAccessDialog` with `AccessDialogProps`, `ResourceApiKeys` with `ResourceApiKeysProps`, `AccessSummary` with `AccessSummaryProps`, `AccessList` (the same props and `label`), `PermissionEditor` with `PermissionEditorProps` and `PrincipalPicker` with `PrincipalPickerProps` and `PickedPrincipal` for pages built with `@k2b/ui/v2` | [Edit access in a dialog](/en/docs/identity/authorization#edit-access-in-a-dialog) |
| `@k2b/cloud/browser/live` | Supported, browser | `live.create` to follow a channel from a Solid island; `liveConnection` for an application's live channels; `createLiveWebSocket` transport for other sockets | [Realtime UI](/en/docs/frontend/realtime-ui) |
| `@k2b/cloud/browser/code-secrets` | Supported, browser | `writeSecret`, `secretCheck`, `valueAllowed`, `SecretListSchema`, `SecretSetSchema`: private editor writes and metadata, shared with the Code page | [Code secrets](/en/docs/platform/code-secrets#ask-for-private-entry-in-gustav) |
| `@k2b/cloud/browser/code-runs` | Supported, browser | `readCodeRunEntries`, `followCodeRun`: authorized entries and live updates for one Code run, separate from its display | [Run entries](/en/docs/platform/code-runs#read-one-run-and-its-entries) |
| `@k2b/cloud/events` | Supported, server-only | `appEvents`: publish declared app events in a transaction; `defineLive`: transactional live updates; `routes(channels)` serves them over one socket per application with access checked at delivery | [App events](/en/docs/platform/app-events), [Live updates](/en/docs/automation/live-updates) |
| `@k2b/cloud/events/testing` | Supported, tests only | `appEventFixture` and `deliverAppEvent` validate event fixtures and subscriber handlers; `installLiveOutbox(db)` installs Core’s events schema in `*_test` databases; real live engine, memory topic controls, the live outbox publisher and topic configuration, and integration outbox startup | [Test app events](/en/docs/platform/app-events#test-a-handler-locally), [Test channels](/en/docs/automation/live-updates#test-channels) |
| `@k2b/cloud/browser/app-badges` | Supported, browser | `refreshAppBadges` reads the app bar's badge counts again after a change | [Layout and navigation](/en/docs/frontend/layout-and-navigation#show-a-count-on-the-app-icon) |
| `@k2b/cloud/browser/app-approval` | Supported, browser | Authenticator namespace for pairing links, device keys and signed API calls | [App approval](/en/docs/operations/app-approval) |
| `@k2b/cloud/browser/mermaid` | Supported, browser | Mermaid configuration that follows Cloud's light and dark colors | [Styling and accessibility](/en/docs/frontend/styling-and-accessibility#render-mermaid-diagrams-with-cloud-colors) |
| `@k2b/cloud/browser/notifications` | Supported, browser | Browser notification state | [Notifications](/en/docs/platform/notifications) |
| `@k2b/cloud/browser/hints` | Supported, browser | `markHintSeen`: remembers a moved-path hint in the browser cookie before dismissal or navigation | [One-time hints](/en/docs/frontend/ssr-pages-and-routing#one-time-hints-for-moved-paths) |
| `@k2b/cloud/browser/pwa-drafts` | Preview, browser | `pwaDrafts`: keep plain typed text per account and field across Cloud app restarts; remove it after saving | [Keep drafts](/en/docs/frontend/mobile-app-pages#keep-drafts) |
| `@k2b/cloud/browser/reload` | Supported, browser | `reloadOnce`: bounded automatic page reload that cannot loop and, under an open modal dialog, offers the reload once the dialog closes; `importOnDemand`: load code when an action needs it and offer a reload when it cannot load; `beginAppAction`: hold automatic Cloud app update reloads during a write the platform does not track, such as an upload with progress | [Realtime UI](/en/docs/frontend/realtime-ui#preserve-reload-behavior), [Islands](/en/docs/frontend/islands-and-hydration#keep-the-first-load-small) |
| `@k2b/cloud/browser/resource-links` | Supported, browser | Recognize pasted Cloud URLs with `resolveCloudUrl()` and read the canonical `cloudOrigin()` | [Resource copy and paste](/en/docs/platform/resource-references#recognize-a-pasted-cloud-link) |
| `@k2b/cloud/browser/resource-clipboard` | Supported, browser | Copy and recognize stable Cloud resource references | [Resource copy and paste](/en/docs/platform/resource-references) |
| `@k2b/cloud/browser/cloud-id` | Supported, browser | "Copy Cloud ID" entry for a resource's "…" menu | [Resource copy and paste](/en/docs/platform/resource-references#copy-a-cloud-id) |
| `@k2b/cloud/browser/panel` | Supported, browser | `openPanel`, `closePanel`, `askPanelConsent`, and `onPanelBeforeLeave`: open or close the panel, ask the slot's consent question again, and protect unfinished provider work | [Panels](/en/docs/platform/panels) |
| `@k2b/cloud/browser/panel-frame` | Supported, browser | `createPanelFrameHost` and `PANEL_READY_TIMEOUT_MS` for an owner-bound provider frame, its protocol and leave guards; separate so provider pages that only use `@k2b/cloud/browser/panel` stay small | [Provider resource pages](/en/docs/platform/panels#host-a-provider-owned-resource-page) |
| `@k2b/cloud/browser/search` | Supported, browser | Open global search with an optional context and register app navigation | [Universal search](/en/docs/platform/search) |
| `@k2b/cloud/browser/widgets` | Supported, browser | `streamWidgets`: read dashboard widgets from Core as each one answers | [Dashboard widgets](/en/docs/platform/dashboard-widgets#read-widgets-from-a-browser) |
| `@k2b/cloud/server/widgets-within` | Supported, server | `loadWidgetsWithin`: read dashboard widgets during a server render within a budget | [Dashboard widgets](/en/docs/platform/dashboard-widgets#read-widgets-during-a-server-render) |
| `@k2b/cloud/browser/commands` | Supported, browser | Open interactive Commands, handle command links, and register context actions | [Capabilities](/en/docs/platform/capabilities) |
| `@k2b/cloud/browser/testing` | Supported, browser tests | Inspect mounted context actions and navigation, press their shortcuts without the layout, and capture search requests | [Universal search](/en/docs/platform/search#test-application-search-and-context-actions) |
| `@k2b/cloud/browser/composer-insert` | Supported, SolidJS | Build insert rows with `cloudInsertMenu` and app-opening rows with `cloudCommandMenu` / `openComposerCommand`; read tags, `commands()` and `state()` from `createCloudComposerCatalog` | [Universal search](/en/docs/platform/search#insert-resources-from-a-composer) |
| `@k2b/cloud/browser/resource-picker` | Supported, SolidJS | Choose a stable resource reference through Universal Search | [Universal search](/en/docs/platform/search) |
| `@k2b/cloud/browser/storage-bucket-select` | Supported, SolidJS | `StorageBucketSelect`: choose the bucket a `storage_bucket` setting points to | [Object store](/en/docs/platform/object-store#show-the-choice-in-your-administration) |
| `@k2b/cloud/geo/ui` | Supported, SolidJS | `CloudMap` with authenticated Core map styles and tiles | [Places and maps](/en/docs/platform/places-and-maps) |
| `@k2b/cloud/browser/files` | Supported, SolidJS | `chooseFiles`: add files from this device or from Cloud apps that offer files, as `File` objects; `saveFiles`, `SaveFilesButton`, `saveFilesLabel`, `SAVE_FILES_ICON`: save copies into Cloud apps that store files | [File providers](/en/docs/platform/file-providers) |
| `@k2b/cloud/clients/core` | Platform-owned, browser | Typed client for the Core platform API | — |
| `@k2b/cloud/workflows/language` | Supported | Workflow compiler, parser, and authoring | [Author workflows](/en/docs/automation/author-and-publish-workflows) |
| `@k2b/cloud/workflows/runtime` | Supported, server-only | Workflow execution runtime | [Workflow effects](/en/docs/automation/effects-retry-and-reconciliation) |
| `@k2b/cloud/workflows/store` | Supported, server-only | Durable workflow store, `createWorkflowWorker`, and `notifyWorkflowWorker` | [Start runs](/en/docs/automation/emit-events-and-start-runs) |
| `@k2b/cloud/ai/tasks` | Supported, server-only | Shared durable application AI task migration, lifecycle and budget; existing `WorkflowAi` names remain stable | [Application AI tasks](/en/docs/operations/application-ai-tasks) |
| `@k2b/cloud/workflows/ai` | Supported, server-only | Durable AI task migration and lifecycle for opted-in workflow apps; `getWorkflowAiBudget()` reads the administrator budget for new work | [Structured and background AI](/en/docs/ai/structured-and-background-ai) |
| `@k2b/cloud/workflows/testing` | Supported, tests | Workflow process fixtures | [Test workflows](/en/docs/automation/workflow-observability-and-testing) |
| `@k2b/cloud/services/image-metadata` | Supported, server-only | Strip metadata from content image uploads without re-encoding | [Image upload privacy](/en/docs/platform/image-upload-privacy) |
| `@k2b/cloud/services/document-extraction` | Supported, server-only | Convert authorized document bytes to bounded untrusted Markdown | [Document extraction](/en/docs/platform/document-extraction) |
| `@k2b/cloud/services/pdf` | Supported, server-only | Render PDFs; merge, extract, split, rotate and reorder pages; prepare print images | [PDF and templates](/en/docs/platform/pdf-and-templates), [Saved maps](/en/docs/platform/saved-map-documents) |
| `@k2b/cloud/services/outbox` | Supported, server-only | `createPgOutbox`: deliver the rows of an application's own outbox table after commit, in order per key | [Migrations and transactions](/en/docs/data/migrations-and-transactions#deliver-an-outbox) |
| `@k2b/cloud/services/migration-ddl` | Supported, server-only | `addColumns`, `createIndexes`, `replaceTrigger`, `withTableLock`: startup DDL that reads the catalog first and waits for a table lock only in bounded steps | [Migrations and transactions](/en/docs/data/migrations-and-transactions#keep-startup-out-of-the-tables-lock-queue) |
| `@k2b/cloud/ssr/code-nav-status` | Supported, browser | `CodeNavStatus` and `codeNavAttentionLabel`: the warning dot of an owner's "Code" navigation entry | [Code page](/en/docs/platform/code-page) |
| `@k2b/cloud/code/schedule` | Supported, portable | `describeCodeSchedule`, `describeCodeTiming`: localized schedule sentences shared by server read models and browser surfaces; `formatCodeMoment` and `formatCodeDay`: one Code moment, or its day, as every Code surface writes it | [Code page](/en/docs/platform/code-page) |
| `@k2b/cloud/ssr/code-schedule` | Supported, browser | `describeCodeSchedule`: a five-field schedule as a short localized sentence | [Code page](/en/docs/platform/code-page) |
| `@k2b/cloud/ssr/code-live` | Supported, browser | `followCodeRuns`: follow payload-free Core run hints, with resync and disposal | [Code run updates](/en/docs/platform/code-page#follow-run-updates) |
| `@k2b/cloud/ssr/code-page` | Supported, browser | `CodePage`: the shared Code page of a resource, rendered in an island; `CodeDatabaseStatus`: authorized database usage, deadline and export controls; `CodeDatabaseDelete`: confirmed unused-database removal | [Code page](/en/docs/platform/code-page) |
| `@k2b/cloud/ssr/code-project` | Supported, browser | `CodeProject`: the same `CodePageData` as a UI v2 project view with a tinted head, the tabs Overview, Runs, Routes, Files and Rights plus app tabs (`tabs`), app entries in its menu (`menu`), "Give access" for the app's own resources on Rights (`access`), read-only files and the `cld code pull` command; place it in a `Canvas` that fills its pane. `CodeProjectEmptyText` (`empty`): the application's words before the resource has Code | [Code page](/en/docs/platform/code-page#show-code-as-a-project-on-ui-v2) |
| `@k2b/cloud/ssr/islands` | Supported, server-only | Shared SSR island helpers | [Layouts](/en/docs/frontend/layout-and-navigation) |
| `@k2b/cloud/ssr/testing` | Supported, tests | `withCoreStylesheet(render)`: render a v2 public page as a current Core serves it, with `v2.css` linked; restores the previous state afterwards | [Frontend testing](/en/docs/frontend/testing#test-ssr-pages) |
| `@k2b/cloud/ssr/WorkspaceNavigation.island` | Supported | SSR-first workspace links for the Cloud mobile menu | [Application shells](/en/docs/frontend/application-shells) |
| `@k2b/cloud/ssr/layout-runtime` | Supported, browser | `layout.update()` and `layout.handleUp()` for islands that navigate in place | [Layout and navigation](/en/docs/frontend/layout-and-navigation) |
| `@k2b/cloud/ssr/*` | Advanced | Named SSR modules; prefer the barrel | — |
| `@k2b/cloud/workflows/editor` | Supported, SolidJS | Workflow authoring controls | [Shared components](/en/docs/frontend#choose-shared-components) |
| `@k2b/cloud/styles/global.css` | Supported asset | Alias for the global stylesheet | [Styling](/en/docs/frontend/styling-and-accessibility) |
| `@k2b/cloud/cli/access` | Supported | Resource access commands | [CLI modules](/en/docs/platform/cli-modules) |
| `@k2b/cloud/cli/capabilities` | Platform-owned | Built-in generic capability client | [App capabilities](/en/docs/platform/capabilities) |
| `@k2b/cloud/cli/events` | Platform-owned | Built-in app event commands | [App events](/en/docs/platform/app-events) |
| `@k2b/cloud/capabilities` | Supported, browser | Runtime-validated capability clients, `readCapabilityReviewContent`, and typed `actionReview` builder | [App capabilities](/en/docs/platform/capabilities) |
| `@k2b/cloud/capabilities/server` | Supported, server-only | Registry-backed capability clients, typed `actionReview` builder, normalized calls (`normalizeCapabilityCall`, `capabilityCallFromTool`, `capabilityInvocationBody`), flat tool schemas (`capabilityToolInputSchema`) and `capabilityCallDigest`; `listCalendarSources(credentials, { deadline, signal? })`, `readCalendarEvents({ credentials, calendars, from, to, deadline, signal?, onSource? })`, and `listCapabilityCatalog({ caller, cursor?, limit? })` read a caller's calendar sources | [App capabilities](/en/docs/platform/capabilities) |
| `@k2b/cloud/capabilities/store` | Platform-owned, server-only | Capability execution history: migration, recording, listing, summary, and retention | [App capabilities](/en/docs/platform/capabilities) |
| `@k2b/cloud/capabilities/testing` | Supported, tests | Provider manifest, evolution, resource-link and localized review checks | [App capabilities](/en/docs/platform/capabilities) |
| `@k2b/cloud/cli/account` | Platform-owned | Built-in account commands | — |
| `@k2b/cloud/cli/apps` | Platform-owned | Built-in application commands | — |
| `@k2b/cloud/cli/admin` | Platform-owned | Built-in administration commands | — |
| `@k2b/cloud/contracts/code-runs` | Supported, browser and server | Browser-safe run-entry input and snapshot schemas | [Run entries](/en/docs/platform/code-runs#read-one-run-and-its-entries) |
| `@k2b/cloud/contracts/notifications` | Supported | Browser-safe notification contracts | [Notifications](/en/docs/platform/notifications) |
| `@k2b/cloud/contracts/geo-snapshot` | Supported, browser and server | Validate map snapshot manifests and image bounds | [Saved maps](/en/docs/platform/saved-map-documents) |
| `@k2b/cloud/contracts/*` | Advanced | Named contract modules; prefer the barrel on the server, and the named module in an island, which then carries only its own schemas | — |
| `@k2b/cloud/config/*` | Advanced | Named configuration modules; prefer the barrel | — |

Every app-facing specialized row has a guide. `Platform-owned` and `Advanced`
rows are exported for Cloud itself or for a narrowly documented integration;
their presence is not an application support promise.

## Preview surfaces

The Cloud app is not released yet, so its part contract and the platform
exports behind it are `Preview`. Their guides say so at the top.

| Surface | Status | Use | Guide |
| --- | --- | --- | --- |
| `installable` option and `AppInstallable` from `@k2b/cloud` | Supported | Give one application its own standalone installation | [App-PWA](/en/docs/frontend/app-pwa) |
| `pwa` option of `defineApp()` from `@k2b/cloud` | Preview | Add the application's pages to the Cloud app | [Define an application](/en/docs/build/define-app#add-pages-to-the-cloud-app) |
| `/pwa/<app-id>` part routes | Preview | Paths that `defineApp()` derives for a part; every other `/pwa` path is reserved | [Pages in the Cloud app](/en/docs/frontend/mobile-app-pages#paths) |
| `PwaLayout` and `PwaLayoutProps` from `@k2b/cloud/ssr` | Preview, server-only | Frame every page of a part | [Pages in the Cloud app](/en/docs/frontend/mobile-app-pages#pwalayout) |
| `ssr.pwaAccess` of the defined application | Preview, server-only | Handle a part request without an app session | [Pages in the Cloud app](/en/docs/frontend/mobile-app-pages#serve-pages) |
| `visiblePwaParts` and `VisiblePwaPart` from `@k2b/cloud/ssr` | Preview, platform-owned | The parts the Cloud app lists on Start | — |
| `PWA_*` constants, `isPwaPartId`, `isPwaShellAvailable`, pairing-link helpers and `Pwa*` schemas from `@k2b/cloud/contracts` | Preview, platform-owned | Paths, limits, pairing and device contracts of the Cloud app | [App sessions](/en/docs/identity/authentication#app-sessions-preview) |
| `pwaDevices`, `PwaError` and their types from `@k2b/cloud/services` | Preview, platform-owned | Pairing, app sessions and device administration | [Account administration API](/en/docs/reference/account-administration#remove-devices-from-the-cloud-app) |
| `sessionKind` on `AuthContext`, `auth.isAppSession`, `auth.rejectAppSession` and `isAppSessionActor` from `@k2b/cloud/server` | Preview | Recognize the Cloud app's session and refuse it where an action would outlive the device | [App sessions](/en/docs/identity/authentication#app-sessions-preview) |

## Platform-owned and limited surfaces

| Entry point | Status | Meaning |
| --- | --- | --- |
| `@k2b/cloud/api` | Platform-owned | Builds the Core platform router, including `createAppBootstrapRoutes` for [signed startup bootstrap](/en/docs/build/platform-start#bootstrap-v1-transport) `createAppMigrationProbeRoutes` and `authenticateSignedAppRequest` for [migration evidence](/en/docs/operations/app-key-status), and `createAiOpenAiRoutes` for Core’s models-only [OpenAI-compatible API](/en/docs/ai/openai-compatible-api) |
| `@k2b/cloud/services/approvals` | Platform-owned | Platform requests, decisions, consumption, lists, and counts; see [Action approvals](/en/docs/identity/approvals) |
| Registry, heartbeat, and runtime helpers from `@k2b/cloud` | Platform-owned | Gateway, Core, and platform composition |
| `@k2b/cloud/services/*` | Advanced | Deep service exports; prefer the barrel |
| `@k2b/cloud/server/*` | Advanced | Deep server exports; prefer the barrel |
| `@k2b/cloud/desktop` | Limited | Exported desktop runtime; outside this application guide |
| `@k2b/cloud/desktop/solid` | Limited | Desktop SolidJS integration |
| `@k2b/cloud/services/ipa/service-account` | Blocked | Explicitly excluded from package exports |

“Limited” means the path is exported but not part of the documented web
application contract. It is not a promise of instability.

## Compatibility-only surfaces

| Surface | Use instead |
| --- | --- |
| `@k2b/cloud/shared` utility re-exports | `@k2b/stdlib` |
| `validator` | `v` |
| Untyped `apiClient` | `api.create<TApi>()` |
| Legacy notification send overloads | Typed notification definitions |
| Legacy access inputs | `AccessSubject` |

See [Deprecations](/en/docs/reference/deprecations-and-migrations) for migration
steps.

## Avoid internal imports

Do not import from package source paths such as:

```ts
import { something } from "@k2b/cloud/src/...";
```

Those paths are implementation details.

`requiresAuth` and the other `requires*` values describe OpenAPI security. They
do not protect a route. Use `auth` middleware.

The `@k2b/cloud/ai` export `CODE_SOURCE_TOOLS` and its `CodeSourceToolName` type
define the flat inputs for direct Assistant server tools. See
[Assistant code tools](/en/docs/ai/chat-interface) for loading and execution.
`createCodeCapabilityTransport` and `CODE_CAPABILITY_TOKEN_HEADER` on this
entry point are platform-owned managed-host helpers, not application APIs.
They keep the turn-bound callback credential outside the sandbox and route
capability calls through Core; see [App capabilities](/en/docs/platform/capabilities).


PDF applications use `renderHtmlToPdf`, `renderFacturXHtmlToPdf` and
`attachPdfFiles` from `@k2b/cloud/services` for HTML conversion, invoice XML
embedding and ordinary file attachments. `preparePdfImage` and its input,
variant, result, and error types are available from `@k2b/cloud/services` and
`@k2b/cloud/services/pdf` for bounded print image preparation.
See [PDF and templates](/en/docs/platform/pdf-and-templates)
for their input, access, cancellation and deployment responsibilities.

### Workspace navigation

`@k2b/cloud/ssr/WorkspaceNavigation.island` supplies SSR-first workspace links.
`@k2b/cloud/ssr/islands` exports `WorkspaceNavigationProvider` and
`provideWorkspaceNavigation` for reactive navigation owned by an application
island, and `V2WorkspaceNavigation`, which puts a v2 `Nav`'s groups into the
phone menu. See [Application shells](/en/docs/frontend/application-shells#supply-mobile-navigation).

The standalone UI exports `createNavigation`, `Navigation`, `NavigationItem`,
`NavigationController`, `NavigationOptions`, `NavigationProps`,
`findNavigationItem`, `BottomSheet`, `BottomSheetProps`, `bottomSheetOptions`, and
`bottomSheetAdaptiveOptions`. See [BottomSheet](/en/ui/layout/bottom-sheet) for
choosing a bottom-edge sheet or an adaptive decision dialog.


`@k2b/cloud/browser/commands` exports `openCommand`, `registerCommandHandler`,
`registerContextAwareCommand`, and `consumeCommandLink` for interactive
[Commands](/en/docs/platform/capabilities#open-an-interactive-flow-with-commands)
and context actions in the global palette. `@k2b/cloud/capabilities` exports
`resolveCommand` for authenticated HTTP clients that need an entry URL.

`@k2b/cloud/contracts` also exports `isCommandPath` to check Cloud paths.
Import it from `@k2b/cloud/contracts/command-path` to use the check without
loading validators.

## Panel page context

Use `readPanelContext(c)` from `@k2b/cloud/ssr` for a provider's first server
render. Browser code uses `getContext()` and `onContextChange()` from
`@k2b/cloud/browser/panel`; host pages with in-document place changes use
`publishPageContext()`. `PanelPageContext` and its strict schema are exported
from `@k2b/cloud/contracts`. See [Panels](/en/docs/platform/panels#page-context)
for consent, ordering, and the rule that refs never grant access.

`clientIp` and `clientIpBucket` from `@k2b/cloud/server` resolve forwarded
addresses and normalize shared network budgets. See
[Limit requests](/en/docs/server/middleware#limit-requests).

Application entry declarations use `appAccess` from `@k2b/cloud`, including
`appAccess.resources()` and `ResourceAppAccessAdapter` for deriving entry from
existing resource rights; see
[App access](/en/docs/identity/app-access). The batch resolver and registry
filtering helpers are platform-owned.

### Map snapshot uploads

`@k2b/cloud/geo/ui` exports `CloudMap`, `CloudMapAttribution` and
`CloudMapProps`. `CloudMap` forwards the browser `MapViewHandle` ref for capture.

`@k2b/cloud/contracts/geo-snapshot` exports `GeoMapSnapshotManifestSchema`,
`GeoMapSnapshotImageSchema`, `GeoMapSnapshotIdSchema`, `GeoMapSnapshotManifest`,
`geoMapSnapshotPart`, `geoMapSnapshotFingerprint` and the `GEO_SNAPSHOT_MAX_*`
bounds. `@k2b/cloud/services/pdf` exports `prepareGeoMapSnapshotAssets`,
`GeoMapSnapshotAssetError`, `GeoMapSnapshotAsset` and
`GeoMapSnapshotAssetErrorCode`. See
[Map images](/en/docs/platform/places-and-maps#export-a-map-image-for-print-or-pdf)
and [Upload preflight](/en/docs/platform/pdf-and-templates#upload-browser-map-snapshots).

### Model-class requests

`@k2b/cloud/ai` exports `AI_MODEL_CLASSES`, `AiModelClass`, `AiModelRequest`,
`AiResolvedModelRef`, `AiModelRequestSchema`, `aiModelClassFallbackChain`,
`parseAiModelChoice` and `AiPeopleModels`. Use them to request a deployment's
model class and interpret the resolved variant. See
[Structured and background AI](/en/docs/ai/structured-and-background-ai#request-a-class).


`readWebPageForPerson`, `WebReaderResult`, and `WebReaderResultSchema` from
`@k2b/cloud/ai` support a person's [web reading view](/en/docs/ai/tools-and-approvals#offer-a-reading-view-to-the-person)
after the application checks chat ownership.

## Workspace speedtest consumers

The private `@k2b/speedtest` workspace shares one measurement contract between
Tools, Cloud CLI and the standalone server's script. It has no Cloud dependency.
Use its supported entries rather than importing source files:

| Entry | Runtime and purpose |
| --- | --- |
| `@k2b/speedtest` | Browser/server: plans, engine, progress and result types |
| `@k2b/speedtest/browser` | Browser: anonymous fetch and XHR upload progress |
| `@k2b/speedtest/node` | Node/Bun: anonymous HTTP transport with socket backpressure |
| `@k2b/speedtest/http` | Browser/server: shared HTTP response checks |
| `@k2b/speedtest/udp-client` | Node/Bun: explicit UDP jitter/loss diagnostic |

See [Run a speedtest server](/en/docs/operations/speedtest-server) for duration,
statistics, anonymous budgets and migration from Cloud's legacy script URLs.

Core's routine definition export uses the framework-owned `exportChatTasks`,
`ChatTaskExportPageSchema`, `ChatTaskExportEntrySchema`, `ChatTaskExportQuerySchema`
and `ChatTaskExportForbiddenError` exports from `@k2b/cloud/ai`. See
[Export automation definitions](/en/docs/operations/automation-definition-export).

### Code owners and normal shares

`CapabilityCodeDefinition` from `@k2b/cloud` declares optional `owners` and
`pages`; `CapabilityCodeManifestSchema` and `CapabilityCodeManifest` are
available from `@k2b/cloud/contracts`. Resource `access.readable` stays
independent of Code ownership. Targets use normal share services without Code
adapters. See [Code access at the target](/en/docs/platform/capabilities#code-access-at-the-target).

Core's title-only owner projection uses `signCodeOwnerRead` and
`verifyCodeOwnerRead` from `@k2b/cloud/capabilities/server`. This is a
platform-owned lifecycle transport, not an application grant API.

Core activation services and status schemas are documented in
[Code activation](/en/docs/platform/code-activation). These Core-owned services
are consumed by the Code CLI, lifecycle, runner and resource UI slices; they are
not application imports from the public platform package.

`lockAccessMutationAuthority` from `@k2b/cloud/server` retains live identity and
directory authority for normal share mutations. `AccessMutationBusyError`
reports retryable lock contention. Use the helper before the target lock and
recheck target management on the same transaction, as described in
[Resource authorization](/en/docs/identity/authorization#retain-manager-authority-while-changing-a-grant).

## Code account handles

`readCodeOwnerAccount(owner, context)`, `CodeOwnerAccountContext` and `CodeOwnerAccount` from
`@k2b/cloud/server` resolve one resource's Code identity with live owner Manage
from root person requests (SSR, API and CLI), never nested capability calls.
`codeOwnerAccount`, `CodeOwnerAccountSchema` and the result type are also in
`@k2b/cloud/contracts`. The target app resolves its own grants separately;
see [resource Code account lookup](/en/docs/identity/code-service-account-handles#resolve-a-resources-code-account).
`PendingAccessEntry` and `AccessDialogProps.pendingEntries` from both access
dialog entries stage [proposed grants](/en/docs/identity/authorization#start-with-proposed-grants)
until Save.

`codeOwnerTitleChanged` from `@k2b/cloud` updates a declared owner's title in its
rename transaction. `resolveDisplayNames` and `CodeAccountDisplayContext` from
`@k2b/cloud/server` present names inside locally authorized target lists.
`codeAccountPresenter` supports adapters that already join account metadata in
one query. See [Code account handles](/en/docs/identity/code-service-account-handles).

The chat runtime also exports `appendAiBackgroundMessages` and
`registerAiTurnAbortHandler` from `@k2b/cloud/ai/runtime` for host-owned durable
[Code review activity](/en/docs/ai/chat-runtime-and-streaming#code-decision-activity).
`AiOpenQuestionsSchema`, `AiOpenQuestionKind` and `AiOpenQuestionSource` from
`@k2b/cloud/ai` describe the shared waiting snapshot.
The browser-safe `@k2b/cloud/contracts/open-questions` entry point exports
`AiOpenQuestionsSchema`, `AiOpenQuestionsCursorSchema` and their types for
[waiting-list pagination](/en/docs/ai/chat-runtime-and-streaming#list-the-persons-open-questions).
`aiOpenQuestionsPage` and `compareAiOpenQuestions` are platform-owned source
composition helpers; applications read through Core's authorized Query.
`listAccessRecipientUserIds` from `@k2b/cloud/server` supplies bounded
[background manager candidates](/en/docs/platform/resource-types-and-discussions#resolve-managers-for-background-notices).


For [Code run snapshots and live entries](/en/docs/platform/code-runs#read-one-run-and-its-entries),
`@k2b/cloud/code` exports `CodeRunEntriesInputSchema`, `CodeRunEntriesSchema`,
`CodeRunLiveEventSchema`, `CodeRunEntries`, `CodeRunLiveEvent` and `codeRunKey` for
the selected run's snapshot and live channel.
The browser-safe `@k2b/cloud/contracts/code-runs` entry point also exports
`CodeRunEntriesInputSchema`, `CodeRunEntriesSchema` and `CodeRunEntries`.
`@k2b/cloud/code` exports `CodeCallEventSchema`, `codeDetailsKey`, the
`CodeOutput*` schemas/types (`CodeOutputWindowSchema` and its type are also
available from browser-safe `@k2b/cloud/contracts`), `emptyCodeOutput`, `appendCodeOutput` and
`applyCodeOutputEvent`, `isCodeOutputLogEntry` and `isCodeOutputStepEntry`. The discriminated
`CodeOutputKnownEntrySchema` describes known kinds; `CodeOutputEntrySchema`
also preserves unknown kinds as opaque objects. The browser entry point
`@k2b/cloud/browser/code-runs` exports `readCodeRunEntries` and `followCodeRun`.
`@k2b/cloud/ssr/code-live` exports `followCodeRuns` for Code-wide lifecycle hints.
Core supplies structured `entries` with `kind`, `level`, `at` and sanitized
`text` parts, plus a stable run-local `id`. Step entries use `kind: "step"`
with sanitized label, description and message parts and a lifecycle status.
The Code SDK exports `logger` and `CodeLogger`, `CodeLogStep` and
`CodeLogStepOptions` for [run-local messages and steps](/en/docs/platform/code-runs#report-steps-with-logger).
`CODE_OUTPUT_STEP_LIMITS` derives step count and field bytes from the existing live-frame budget. Browser consumers narrow known kinds before rendering text and
named secret markers, retaining unknown kinds for identical window accounting.
`@k2b/cloud/events` exports `LIVE_LIMITS` and `defineLive` includes
`publishTransient` for committed observations; see
[Live updates](/en/docs/automation/live-updates#publish-a-committed-observation-without-sql).
