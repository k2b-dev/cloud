---
title: API usage notes
navTitle: API usage notes
section: Reference
order: 1206
description: Use panel page context, map snapshots, model classes, and workspace speed tests.
tags: [api, imports, boundaries, compatibility]
updated: 2026-12-29
---

# API usage notes

Continue from [API surface](/en/docs/reference/api-surface).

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

`buildAccessPrincipalPermission` from `@k2b/cloud/server` is the level that a
matching access entry gives, for a query that reads levels itself. It caps Code
and an account of an object at `read` on a public entry. The two belong together: a query
that passes the column `permission` to `buildAccessPrincipalCondition` reads the level only
with this function. With `permission: null`, these accounts match no public entry.
`canBecomeFirstManager` answers whether a caller
may create a resource at the top level of an application. See
[Filter lists in SQL](/en/docs/identity/authorization#filter-lists-in-sql) and
[Keep at least one manager](/en/docs/identity/authorization#keep-at-least-one-manager).

`renewAccess`, `accessAtRest`, and `buildAccessServiceAccountCondition` from
`@k2b/cloud/server`, and `serviceAccounts.isActive` from `@k2b/cloud/services`,
serve an account that a person owns and that has rights of its own. On a public entry,
`buildAccessPrincipalPermission` caps this account at `read` too. The functions that
create such an account or add a key to it work only in Core. See
[An account of a person with rights of its own](/en/docs/identity/service-accounts#an-account-of-a-person-with-rights-of-its-own).
