---
title: Platform contract migrations
navTitle: Platform contract migrations
section: Reference
order: 1257
description: Apply the platform contract migrations required by the deployed release.
tags: [deprecations, migrations, compatibility]
updated: 2026-12-21
---

# Platform contract migrations

Continue from [Deprecations and migrations](/en/docs/reference/deprecations-and-migrations).

## The log list keeps its filters in new address parameters

Operator note: the log list at `/admin/observability/logs` filters by time
range, several levels, several sources, request ID and text, and groups by
minute or source. Its address holds that state:
`time=last-15m`, `level=warn,error`, `source=mail,gateway`, `request=7f3a9c`,
`q=timeout` and `group=minute`. A custom range is
`time=2026-11-24T08:00Z..2026-11-24T09:30Z` (UTC, at most 31 days).

Old addresses keep working: the page redirects `window=6h`, `search=…`,
`level=all` and repeated `source=` parameters to the new form. No migration is
needed.

`GET /api/logging` takes the same parameters beside `page` and `per_page`,
still accepts `search` and `since_hours`, and answers with `levels`, the
matching entries per level. It refuses an unknown parameter or value with
`400` instead of ignoring it. `GET /api/logging/sources` takes `since_hours`.

## Capability views replace table presentations and review previews

A capability now shows people a [view](/en/docs/platform/capability-views): the
same declarative blocks as Code pages. This is a major cut; there is no
compatibility path for writers.

**App authors:**

- Replace `CapabilityResult.presentation` (`kind: "table"`) with
  `view: { version: 1, blocks: [{ kind: "Table", rows: { from: rowsPath }, columns }] }`.
  A column names a `path` relative to each row; `rowLinksPath` becomes a
  `rowHref` path or a `Link` block. `CapabilityTablePresentationSchema` is gone.
- Replace the review fields `preview` and `content` with `review.view`. Use the
  table in [Approvals](/en/docs/platform/capability-views#approvals): a message
  or page becomes a `Draft`, an event, task, file, or field change becomes a
  `Detail` (with `before` for old values), a rule becomes `Text` and `Detail`.
  Draft field names must be top-level keys of the Action's input.
- Remove `receipt.preview`; a receipt keeps its sentence and slots.
- Serve images through your app's own route; a view never loads a picture from
  another server.
- `Approvals` no longer accepts `layout="band"`; a list with `link` shows the
  same card as every other place. `ActionQuestion` is removed; Cloud draws every
  approval with `ApprovalCard`.
- `Chat.Decision` in `@k2b/ui` requires `kind` and `source`, takes `details`
  instead of `preview`, and no longer accepts `confirm.variant`.
- `Chat.Preview` and `Chat.Mark` were removed from `@k2b/ui`; use review `view`
  blocks for Cloud approval details, or your own JSX in `details.content` elsewhere.

**Operators:** open approvals and stored conversations stay valid. Cloud converts
stored reviews with `preview` or `content` and stored table presentations into
blocks when it reads them; their digests do not change, and converted drafts are
not editable. Upgrade every application that returns reviews together with Core:
an older app that still sends `preview` or `content` gets an invalid-response
error after the upgrade.

Until Cloud 0.86, Core still accepts `presentation` in an ordinary Query or
Action result from an app built on an older `@k2b/cloud`. When Core shows the
result itself (Assistant, choices, MCP) and the result has no `view`, Core
replaces the table with the same table view it shows for stored results, titled
with the capability's title. Otherwise Core drops it and returns the result
without it: for callers that read results with their own SDK, when the result
already has a `view`, when the table does not fit a result view, and when Core
cannot read the app's registration. Stream completions still reject it. Core logs one warning
per app and capability in each Core process: `Capability result uses the
deprecated presentation field`, with `appId`, `kind`, `capabilityId`,
`outcome` (`mapped` or `dropped`), and `removedIn`. The warning never contains
result data. Use it to find the apps to upgrade. From 0.86 on, such a result is
an invalid response again.

## Geo uses a global budget

`geo.person_daily_credits` and the admin budget field `personDailyCredits`
have been removed. Stored daily values are ignored. Use
`geo.monthly_budget_credits` for the installation-wide credit budget and
`geo.plan` (or `geo.custom_rps` for Custom) for the shared request rate.
The retained capability result field `person.exhausted` is always `false`.

App servers may call `geoClient.autocomplete(input)` without an app key or
session through the private Core origin. Existing caller arguments remain
supported. See [Geo rollout](/en/docs/operations/runtime-configuration#anonymous-internal-geo-autocomplete).

## Capability targets: major release operator note

Before upgrading, back up the database and inventory third-party capability
providers and callers. Upgrade their `@k2b/cloud` dependency and declare
`target` on every resource Action. Remove the primary resource ID from `input`,
put additional destinations in `refs`, and retain child IDs with containment
checks. `code: false` marks effects that reach another application; it does
not replace a local target. Shared foreign-provider contracts keep their
published shapes. See [App capabilities](/en/docs/platform/capabilities#name-the-resource-an-operation-acts-on).

Stop all old Core, Assistant and Mail replicas and workers. Deploy converted
providers and callers in the same upgrade window. Start Core, then Mail, then
Assistant using the staged [upgrade commands](/en/docs/operations/upgrade-to-code#4-upgrade).
Core and Mail run their migrations before their workers. Refresh cached catalogs, schema hashes and
generated clients. Do not run mixed old and new writers. A rollback requires
the matching pre-upgrade database backup and previous application images.

After startup, verify a target-bound Action and re-request aborted interactive
approvals. Old routines and Mail rules stay retired. Rebuild only the needed
definitions as reviewed Code, following [Upgrade to Code](/en/docs/operations/upgrade-to-code).
The following sections describe retained application-specific input changes.

## App workload credentials are delivered automatically

Core now issues and rotates a credential for every registered app instance.
Remove `CLOUD_MAIL_APP_CREDENTIAL` from Compose environment files and secret
injection. Update Core and app images together so both support automatic
delivery. Keep `CLOUD_CORE_INTERNAL_ORIGIN` pointing at Core's private listener.
After the upgrade, check the credential state under **Administration → App
credentials** and verify the app's background work. Then revoke the old manually
created Mail credential there.
Removing its old Compose input does not itself revoke that credential.

For apps without an app key, the deprecated `CLOUD_APP_CREDENTIAL` remains an
explicit host-run override and takes precedence over automatic delivery. Existing admin UI, API and CLI creation and revocation
paths remain available. See [runtime configuration](/en/docs/operations/runtime-configuration)
for credential lifetimes, recovery after revocation, and the shared-infrastructure trust limit.

## Base settings are one administration area with new addresses

**Administration → Base settings** collects General, Legal, PDF rendering,
Places & maps, and CLI. The old addresses return `404` or another settings tab
and do not redirect:

| Before | Now |
| --- | --- |
| `/admin/settings?tab=general` | `/admin/base` |
| `/admin/settings?tab=legal` | `/admin/base/legal` |
| `/admin/settings?tab=pdf-rendering` | `/admin/base/pdf` |
| `/admin/settings?tab=cli` | `/admin/base/cli` |
| `/admin/places-and-maps`, `/admin/settings?tab=places` | `/admin/base/places` |

The sections save with the button in the column head. A value someone else
changed in the meantime shows at its field with **Take their value** and
**Save my value**. `GET /api/admin/core/settings/entries?group=<group>` returns
the current values and versions of one settings group for administrators.

Operators: no migration is needed. Update bookmarks and links in your own
runbooks.

## Unknown principals and audiences have no English display name

`resolveDisplayNames()` no longer invents English names. A deleted or unknown
person, group, or service account and the `authenticated` and `public`
audiences now come back without `displayName`, and the return type marks
`displayName` as optional. Before, these entries read “Unknown User”,
“All users (incl. guests)”, or “Public” in every language.

Render principals with `principalLabel(entry, locale)` from
`@k2b/cloud/access/ui` or `@k2b/cloud/shared`. It localizes audiences and
missing principals and never falls back to an ID. Code that reads
`entry.displayName` directly must handle the missing value; `PermissionEditor`
and `PrincipalPicker` already do. See
[Resource authorization](/en/docs/identity/authorization#show-names-instead-of-ids).

## Action policies and per-call reviews replace approval and catalog sentences

Action `approval`, `CapabilityActionReview`, and `presentation.sentences`
are deprecated and will be removed with the next major release. This release
accepts both contracts. Follow the [application migration guide](/en/docs/platform/capabilities#migrate-an-application),
and upgrade Core and the applications that call Actions before an app returns
the new review or receipt shapes.

The new review shape is `CapabilityActionCallReview` with
`CapabilityActionCallReviewSchema`. `CapabilityActionReview` and
`CapabilityActionReviewSchema` keep the old shape in this release; the next
major release gives that name to the new shape. Because a review can now have
either shape, `data` in `CapabilityActionReviewResult` and in review client
results is `CapabilityActionReviewData`. Code that reads it narrows with
`"sentence" in data` or parses it with the schema of the shape it expects.

## Actions can word their own approvals and receipts

This change is additive; existing declarations behave as before. A capability
presentation catalog may now declare `sentences` per Action, `approval`,
`done`, `rejected`, and `notRun`, with placeholders for input and result fields,
and translate them under `translations.<locale>.actions.<id>.sentences`.
`app.start()` validates them against the Action's schemas. The Assistant's
approval card now shows what will happen as its title, with the app name in
the line below; receipts, step rows, and code approvals use the app's
sentences, and an Action without them reads as its title with up to two
labelled input fields. The approval text of `cld assistant actions` starts
with the app and its sentence, followed by the live review message it showed
before. "Done" receipts now read "Done: …" like the other states. The model
may add an optional `approvalReason` to an Action call that waits for
approval; Cloud shows it as a labelled reason and removes it before the app
sees the call. `getCapabilityActionWording()` in
`@k2b/cloud/capabilities/server` gives an app the same wording for its own
approval cards. A Cloud release that does not know sentences ignores them and
keeps the generic wording. Mail, Spaces, and Files word their main Actions. No
setting, data, or migration is involved. See
[Word Actions for people](/en/docs/platform/capabilities#word-actions-for-people).

## Capability readers ignore fields from newer releases

Capability manifests and catalog pages are now read tolerantly: a reader
ignores top-level fields that a newer Cloud release added and leaves out only
the entries it cannot read completely. Readers of earlier releases fail on a
whole catalog page, or skip the application, as soon as its manifest carries
one new field. See
[Read manifests from other Cloud releases](/en/docs/platform/capabilities#read-manifests-from-other-cloud-releases).

- Update `@k2b/cloud` once in your own applications. Their global search
  reads the catalog for Commands, as do `listCapabilityCatalog()`,
  `getCapabilityCatalogApp()`, and `CapabilityCatalogSchema`. Later manifest
  fields then no longer break them.
- Update the `capabilities` CLI plugin of each `cld` profile with
  `cld plugins update capabilities`.
- `app.start()` now rejects a capability declaration field its release does
  not define, at every level, instead of ignoring it: in the declaration, a
  Type, Query, Action, or Command, Universal Search, a search tag, or a stream.
  Remove such a field or update `@k2b/cloud` to the release that defines it.
- `CapabilityManifestSchema` is now a Zod pipe instead of an object schema. It
  no longer has `.shape`, `.extend()`, `.pick()`, or `.strict()`, and
  `z.input<typeof CapabilityManifestSchema>` is `unknown`. Parse with it and
  use the `CapabilityManifest` type for the result.

## Workflow action costs

Move budget counts from `plan().consumes` into the action's `cost(ctx, config)`
hook. `plan()` now produces only dry-run summaries, issues and optional output;
it is never called during execution. Both modes use `cost()` for budget counts.
Update all action declarations together with the platform; there is no fallback
to `plan().consumes`. No stored workflow data migration is required.
See [effect budgets](/en/docs/automation/effects-retry-and-reconciliation#plan-and-charge-effects).

## Contextual Universal Search

Search Queries now accept an optional resource scope in the canonical input
schema and may declare local `scopeTypes`. Update all search-provider images
together with the platform; old manifests do not match the new shared schema.
No stored data changes are required. Use
[the shared browser search API](/en/docs/platform/search#open-search-from-an-application)
in place of app-local navigation Spotlight dialogs. Selection pickers remain
separate.

## Notebook scripts are now inert Markdown

Notebooks no longer executes fenced `script` blocks. Existing source remains
in each note as visible code. Use `:::toc` for an in-note contents list and
`:::query` with named `:::data` properties for notebook summaries. Update
automation that sends `scriptsEnabled` or uses `--scripts-enabled`; the
setting and script-specific APIs are removed.

The shared `markdown.render()` and `markdown.renderSync()` helpers also render
`script` fences as ordinary code blocks. They no longer emit executable source
carriers or output containers. Application authors must remove any custom
enhancer that depended on those carriers; Markdown rendering does not execute
user code. Help examples remain inert.

## UI

| Old | Current |
| --- | --- |
| `DockWorkspace` | `Panes` with application-owned layout state |
| `DateTimeInput` | `DatePicker` or `DateTimePicker` |
| `SettingsModal` | [`SettingsDialog` from `@k2b/ui/v2`](/en/docs/reference/migrations-frontend#move-resource-settings-to-settingsdialog) |

`DockWorkspace` remains only for legacy screens. Do not extend its persistence
format.

Use the [UI catalog](/ui) to inspect the current UI contract.

## Shared utilities

Import generic utilities directly from `@k2b/stdlib`.

`@k2b/cloud/shared` continues to re-export `dates`, `calendar`,
`encoding`, `fileIcons`, and `gradients` for older applications.

Cloud-specific shared helpers remain on the Cloud path.

## Capability protocol 3

**Breaking:** Core works only with applications that were built with this release of `@k2b/cloud`. Capability manifests
declare `protocolVersion: 3`, and the version of calls between applications rises to `2`. Both
numbers come with `@k2b/cloud`. In your own code, only the line `protocolVersion` in
`defineCapabilities(...)` changes. Build every application again with the new package, also one
without capabilities. There is no adapter for an application with other numbers.

Core does not offer the capabilities of such an application and passes no calls to it. It accepts no
calls with the application's own sign-in, with a mandate or from its workloads, and does not ask it who
may see an event. A caller gets `503` with the code `APP_UPDATE_REQUIRED`, and Code
gets `app_update_required`. Treat it like an application that does not answer right now: keep what you
stored about its objects, and try again later. The application's own pages stay reachable.

A request that an application sends with the sign-in of the person who uses it counts as a request of
this person. Core cannot see which application sent it, so it does not refuse it.

The HTTP routes under `/capabilities/v1` keep their addresses. No database migration is required.
Hashes of input and data schemas do not contain the number, so stored references to streams, views and
mandates stay valid.

[Rebuild applications from outside first](/en/docs/operations/deployment-upgrades#rebuild-applications-from-outside-first)
describes the order for the person who runs the installation.

## Capability protocol 2

Capability manifests now include a required `commands` array. Providers declare
`protocolVersion: 2`; compilation emits an empty array when no Commands are
published. Protocol 1 manifests are rejected, with no compatibility adapter.
Upgrade the shared package and every provider together. The existing
`/capabilities/v1` HTTP routes remain unchanged; the manifest protocol is a
separate contract. No database migration is required.

Mail's interactive task/event creation now opens the owning Spaces form through
a Command. The old Mail `POST .../conversations/:conversationId/spaces/items`
and `GET .../spaces/:spaceId` form-support routes are removed. Existing resource
link/unlink operations and calendar automation continue to use their domain APIs.
