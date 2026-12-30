---
title: Frontend migrations
navTitle: Frontend migrations
section: Reference
order: 1253
description: Apply the frontend migrations required by the deployed release.
tags: [deprecations, migrations, compatibility]
updated: 2026-12-26
---

# Frontend migrations

Continue from [Deprecations and migrations](/en/docs/reference/deprecations-and-migrations).

## Keep table preferences by column ID

Replace `Table.persist` with `createTableLayout` from `@k2b/ui/v2`. Give each
column a unique, stable `id`. Keep that ID when you translate a label or
reorder the columns. Use a separate layout key for each list.

Read the initial value on the server with `readTableLayout(cookieHeader, key)`
and pass it to the island. Create the layout once with
`createTableLayout({ columns, key, initial })`. Pass it to both
`<Table columns={layout} … />` and `<ColumnMenu layout={layout} />`.
Omit the key to keep preferences for the current instance only.

For remote sorting, `tableOrder` takes the list query, the confirmed state
and an optional `pending` accessor for the requested sort. Keep showing the
confirmed rows until the response arrives. See the
[article table](/en/ui/v2/lists-and-tables#articles-and-returns).

## Show event histories with Digest

Replace `ActivityList` and `ActivityCard` with `Digest` from `@k2b/ui/v2`.
For a dialog, render the same history inside `Dialog` in place of
`openActivityDialog`. Pass `timeline` and an array of `ActivityEntry` values
as `activity`. Put the action and object in `text`, the name in `actor` and
the displayed time in `time`. Use `actor: null` for an automatic event.
Keep essential information visible. The new `detail` function supplies
content that appears only when the reader expands an entry.

For large histories, use `VirtualList` with `lines={2}` and
`loadingShape={{ lead: "timeline" }}`. Render each row with
`<Digest.Event timeline virtual entry={entry} connected={hasNextInGroup} />`.
The last event of each group ends the line.

## Preview files with Lightbox

Import `Lightbox`, `LightboxProps`, `LightboxItem` and `LightboxAction` from
`@k2b/ui/v2`. For text, Markdown or code, import `lightboxRenderers` from
`@k2b/ui` and pass it as `renderers`. Include the full stylesheet as well as
the v2 styles. With only v2 styles, pass `renderers={null}`. The viewer then
shows file details and available download actions for text formats.

For an overlay, supply `index`, `onIndexChange` and `onClose`. For an inline
preview, set `embedded`, give the parent a height and omit `onClose`.
Ship the PDF engine, worker, and both decoder files together. See
[media previews](/en/ui/content/media#lightbox).

## Choose with TileButton

Replace `ChoiceTiles` with one `TileButton` from `@k2b/ui/v2` per choice.
For a single selection, set `type="radio"`, use the same `name` for the
group and pass each tile its `value`, `checked`, `onChange` and `label`.
Use `type="checkbox"` for independent choices. For navigation, give the
tile an `href`. See [tile buttons](/en/ui/v2/actions-and-menus#tile-buttons).

## Move resource settings to SettingsDialog

Replace `SettingsModal` and its surrounding bare dialog with
[`SettingsDialog`](/en/ui/v2/dialogs-and-overlays#settings-in-one-window) from `@k2b/ui/v2`. Mount
it once when the user opens settings. Pass `title`, optional `meta`, a
`createSettings()` instance, and an `onClose` callback that unmounts it.

- Replace `SettingsModal.Tab` and `SettingsModal.Group` with a `tabs` array.
  Each entry has a stable, unique `id`, a `label`, an `icon`, an optional
  `group` label, and a `content` function. Use names such as `shield` for
  icons. Put descriptions and destructive actions in the form. The dialog
  supplies its own close label and styling.
- Use `initialTab` to choose the opening category. For URLs or navigation
  controlled by the app, use a settings page with `SettingsBar`.
- Remove `SettingsModal.Footer`. Register each independent save with
  `settings.add()`. Save and Discard appear together when the first value
  changes and act on all changed sections.

## Show progress with Steps

Replace `ProgressPath` with [`Steps`](/en/ui/v2/record-and-detail#a-tab-with-groups)
from `@k2b/ui/v2`. Give the sequence a `label` and pass `items` with a
`label` and a `state` each. Use `done` for completed steps, `now` for a step
in progress and `next` for future steps. The state determines the symbol.
Use text for `meta` and supply `href` to link it to a record.
The `Steps` export from `@k2b/ui` still renders numbered instructions.

## The UI returns to the look of 0.83

Operator note: Cloud's UI returns to the look of 0.83. The behavior, backend
and data changes of 0.84 stay, so no migration, configuration or data step is
needed. People see the app shell, tables, fields, sections, dialogs, menus,
sheets and toasts as in 0.83; drag and drop keeps its 0.84 behavior, with the
dimmed card, the target line and the drop overlay.

`@k2b/ui` removes the components and options that only the flat build had:

- the components `Area`, `FactGroup`, `FieldGrid`, `FileName` with
  `splitFileName`, `FloatingPill`, `RowGroup`, `StatusRow` and `TaskRow`, with
  their prop types;
- the types `DropdownSubmenu`, `PanelDialogError` and `PlaceholderTone`;
- the entry `@k2b/ui/layout-check`;
- the options `primary` and `list` of a `DataTable` column,
  `collapsibleGroups` and `defaultCollapsedGroups` of `DataTable`, `submenu`
  of a `Dropdown` item, `error` of `PanelDialog`, `tone` of `Placeholder`,
  `iconColor` of `Section`, `current` of a `ProgressPath` step, and `href` of
  a `Breadcrumbs` item;
- the value `"reading"` of `AppWorkspace.Main`'s `width`;
- the tone `yours` of `NoticeCard` and `StatusBadge`.

`Breadcrumbs` needs its `onSelect` again, because its items no longer carry
links.

An application that adopted these in `@k2b/ui` 0.64 uses the building blocks
of 0.63 again: `Section` and `DetailPanel` for grouped facts and fields,
`DataTable` columns without list roles, `Dropdown` items without submenus, and
a `NoticeRow` or `NoticeCard` for a dialog's error. `ChatDecisionField` and the drag-and-drop API (`DropOverlay`,
`dropOverlayPages`, `dragStatus`, `SortableMove` and `useSortableMoveMenu`)
stay.

## Pulse SQL history belongs to the open console

Before upgrading, export SQL you need with `cld pulse queries get <id> --base <base> --json`
on the previous version. Replace bookmarks to `/queries` and `/sql/:queryId`
with `/app/pulse/:baseId/sql`. The console keeps a draft and shows recent runs
while open. It no longer stores named SQL queries or serves the API under
`/api/pulse/bases/:baseId/queries`. See [Pulse SQL](/en/apps/pulse#console-urls-and-assistant-drafts).

The upgrade leaves existing rows of `pulse.saved_queries` in place. The service
does not read them. Historical idempotency receipts still expire on schedule.
Removing stored queries requires a separate data review.

## Pulse dashboards and the overview are removed

Pulse no longer has dashboards or an overview. These are gone:

- the dashboards and the overview in the Pulse app, including dashboard JSON
  definitions and pinning saved queries to the overview;
- the `dashboards` and `overview` API routes under `/api/pulse/bases/:baseId`;
- the capabilities `pulse.dashboard.list`, `pulse.dashboard.read`,
  `pulse.dashboard.save`, `pulse.dashboard.publish`,
  `pulse.dashboard.unpublish` and `pulse.dashboard.delete`, and the
  `pulse.dashboard` resource type;
- `pinned` in saved-query input and output, and `cld pulse queries save
  --pin`/`--unpin`;
- `cld pulse dashboards`.

Public dashboard links stay reachable but answer `410` with a page saying the
link is no longer valid. The page names no dashboard.

Where things are now:

- A base opens on **Sources**, which shows what needs attention.
- Numbers and charts for other people are Code pages that read the base, such
  as `pulse.base(id).sql.run(...)`. Cloud shows such a page only to people who
  may read the base ([Show Pulse data on a page](/en/apps/pulse/automation#show-pulse-data-on-a-page)).
- The SQL console stays. Old links to
  `/app/pulse/:baseId/dashboards` open the base.

The old data stays in Postgres, unused: the tables `pulse.dashboards`,
`pulse.dashboard_operations`, `pulse.dashboard_runs` and
`pulse.overview_state`, and the column `pulse.saved_queries.pinned`. A later
release removes them after a review; this page will announce it. To keep a
dashboard definition as a file, export it **before upgrading** with
`cld pulse dashboards get <dashboard-id> --json` on the old version.

## One compact approval frame

`ApprovalFrame` from `@k2b/cloud/approvals/ui` now renders the same compact
summary for Capability Actions, Code versions and administrator reviews.
Replace `outcome` and `factLines` with the current `sentence` and `reason.text`;
put complete proposals in `details.content` and additional facts in `meta`.
Pass `details.content` as a function so it mounts when **See everything** opens.
Existing `confirm`, `decline`, `back` and `remember` callbacks keep their meaning;
draft editing and remembering are available in the details dialog.
Use `secondary` for a direct second decision and `detailsPlacement="quiet"`
for a proposal link in the quiet line. Capability rejection stays direct;
admin rejection/change opens its decision dialog without a proposal step.
`status` supplies metadata, not a second visible state label.
See [Cloud approvals](/en/ui/cloud/approvals) for the current props and flow.
Stored approvals, authorization and decision endpoints are unchanged.
Focused `@k2b/cloud/approvals/frame`, `/list` and `/navigation` entries keep
proposal rendering out of summary-only views; the combined `/ui` entry remains.
Optional `details.load` prepares deferred UI before the dialog opens, with a
visible error and retry through **See everything** if loading fails.

## Conflict errors take the whole sentence

`err.conflict(message)` from `@k2b/cloud/server` (and `@k2b/stdlib` 0.33.0,
which it passes through) now uses its argument as the whole message and adds
nothing. Before, it added ` already exists`, which turned sentences such as
`Task changed; read it and retry` into `Task changed; read it and retry already
exists`.

Applications that passed only a subject write the sentence out with the same
meaning: `err.conflict("API key")` becomes `err.conflict("API key already
exists")`, and a revision conflict reads, for example, `Template changed;
reload it and retry`. Calls that already pass a sentence need no change. For
operators nothing changes beyond the wording of some 409 messages. Built-in
applications are updated; check third-party applications when they move to
this Cloud version.

## Saved signed bar rows render again

Bar charts saved with `layout: "rows"` and negative values under Cloud 0.69
render again. Cloud 0.70 had incorrectly rejected them. Upgrade and
reopen the saved chart; no data migration or JSON edits are required.

Signed rows retain source order and draw around zero. Ordered categories,
reference lines, per-bar colors, explicit value visibility and axis settings
also keep the original row drawing. Plain unordered nonnegative rows keep
their ranked presentation. Ranking options (`share`, `limit`, `tone`) require
nonnegative data; the schema rejects them on signed rows with a clear message.

## @k2b/ui Calendar month reads range

The `Calendar` month view now reads `range`. With `range`, the month scrolls
through the weeks of that range, names the month in the middle, and calls
`onLoadEarlier` and `onLoadLater` near its ends. Before, only the day and week
views with `dayHours` read `range`, and the month always paged. A host that
passes `range` in every view gets the scrolling month after the upgrade. To
keep the paged month, pass `range` only in the day and week views, for example
`range={view === "day" || view === "week" ? range : undefined}`. See
[Calendar](/en/ui/content/calendar).

## Spaces scrolling calendars load days in blocks

The Spaces day and week views load days a week at a time. Month now scrolls
through continuous week rows and loads eight weeks at a time. The internal
`GET /api/spaces/workspace/view` endpoint accepts `from`, `to`, and
`includeTray` for every calendar view but the year, for at most 366 days.
`cv` names the view: `day`, `week`, `2weeks`, `3weeks`, `4weeks`, `month`,
`year`, or `list`. The page still opens the month for the weeks and the list.
Every calendar snapshot carries `range`, the days it loaded from midnight
to midnight. Queries for these views include entries until 06:00 after the
last day, so timed views can keep the night with the day before. The year
view ignores `from` and `to`; an old timeline link opens the scrolling month
of its day. No setting, data migration, or operator action is required.
See [Spaces](/en/apps/spaces).

## The dashboard becomes one board of widgets in three sizes

The dashboard no longer has the focus, overview, and side zones, widget
widths, arrow ordering, the name color, or the per-device cookie that left
empty widgets out. Each person has one board: an ordered list of widgets, each
in a small, medium, or large size, edited on the board itself and saved without
a reload. A gallery lists the widgets the person may use, with live previews.

The widget declaration is extended, not replaced. `defineApp({ widgets })`
accepts `title`, `description`, `sizes`, `defaultSize`, `suggest`, and
`requiresRoles`, and `presentation.translations.<locale>.widgets` translates
titles and descriptions. A handler reads the requested size with
`getWidgetRequest(c)` from `@k2b/cloud/server`. A widget without `sizes` keeps
working as a `large` widget. `presentation.defaultZone` and
`presentation.defaultSpan` are deprecated; declare `sizes` and `defaultSize`
instead, and keep an existing `presentation` while saved boards are converted.
`defineApp()` now rejects a widget ID that contains `@` and a `suggest` that is
not a boolean. The widget stream accepts `widget=<appId>/<widgetId>@<size>`,
and `streamWidgets()` takes `sizes`.

Saved dashboard settings are converted once, on each person's next visit, into
the board they saw: the saved order, the zones and widths they chose, and
otherwise their apps' recommendations. A widget in the side column becomes
small, a wide one large, and any other medium; a widget that does not offer
that size yet shows in its default size until it does. A widget switched off is
not on the board. People who never changed a widget follow the new default
board. Shortcuts stay; the name color is dropped. The
`dashboard.user_settings` table gets a `board` column; the old columns stay
and are emptied as each person's settings are converted. Deploy Core and the
Dashboard together; see
[Upgrade the dashboard to one board](/en/docs/operations/deployment-requirements#upgrade-the-dashboard-to-one-board)
and [Dashboard widgets](/en/docs/platform/dashboard-widgets#board-and-gallery).

## Dashboard widgets stream in one by one

The dashboard no longer waits for widgets before it sends the page. It renders
a fixed space for each widget and loads all of them in the browser from the
new streamed `GET /api/widgets/v1`, where each widget has its own 8-second
budget instead of 500 ms and Core runs at most eight at a time. One stream ends
after 30 seconds, when its signed invocations expire, so on a dashboard with
many slow widgets the last ones can report a timeout. A widget that fails or
times out shows **Try again** in its own space. The single-widget
`GET /api/widgets/v1/<appId>/<widgetId>` keeps its responses and uses the same
8-second budget. Widget handlers and their responses are unchanged; each widget
now has the fixed height of a `@k2b/ui` frame, and content taller than that
scrolls inside it. The `@k2b/ui` `compact` widget frame grows from 12rem to
14rem, and fixed frames scroll instead of cutting off taller content. No
setting or migration is involved. See [Dashboard widgets](/en/docs/platform/dashboard-widgets#loading-timeouts-and-failures).

## Spaces removes the calendar timeline

The Spaces calendar no longer has a **Timeline** view. A saved link with
`cv=timeline` opens the month view of its day instead of failing. The row of
overdue tasks and the reader's undated tasks moves below the **Day** view.
The internal `GET /api/spaces/workspace/view` endpoint no longer reads `from`,
`to`, and `includeTray`, and a calendar snapshot no longer carries `range`;
only the timeline used them. A day view snapshot carries `tray`. No setting,
data, or migration is involved. See [Spaces](/en/apps/spaces).

## A failing island shows a notice instead of freezing

Cloud now uses `@k2b/ssr` 0.15 and `@k2b/stdlib` 0.28. Each island mounts
inside its own error boundary, and `defineApp` gives it Cloud's localized
notice with **Try again**. See
[When an island fails](/en/docs/frontend/islands-and-hydration#when-an-island-fails).
Remove root `ErrorBoundary` wrappers that an island only had for protection.
Dialogs and floating windows from `@k2b/ui` get their own boundary and notice.
A dialog whose content throws while it opens no longer closes and rejects its
promise; it shows the notice and resolves `undefined` once closed.

Query and mutation state now describes only the load or the write. A component
that throws while it renders a query's or mutation's data no longer sets
`error()` or calls `onError`. `onSuccess` runs after `data()` and `loading()`
are updated, and `mutate()` and `retry()` reject with an error thrown by
`onSuccess`. Code that relied on `onError` for such errors moves that handling
to `try`/`catch` around `await mutate()`. See
[Browser clients and mutations](/en/docs/frontend/browser-clients-and-mutations#run-a-mutation).

A `Link` from `@k2b/ssr/nav` without `onNavigate` is now a plain link with a
full page load; `replace` and `scroll` apply only together with `onNavigate`.
The `@k2b/ui` navigation components already pass `onNavigate` when they enhance
navigation.

## Info blocks follow one grammar

Markdown info blocks (`:::note`, `:::info`, `:::success`, `:::warning`, and
`:::danger`) follow one grammar in `MarkdownView`, the shared
`markdown.render()` helpers, Help, Notebooks, and PDF exports. Stored content
that relied on the older rules of one renderer can look different:

| Before | Now |
| --- | --- |
| The shared renderer drew a block inside a list item | Blocks work at the top level only; inside a list, a quote, or another block the text stays as written |
| A line that starts with `:::`, such as `:::trailing`, closed a block in the shared renderer | Only a line that holds just `:::` closes a block |
| The shared renderer read only bold, emphasis, and inline code in the body | The body is ordinary Markdown, including lists, links, and code |
| A block right after a paragraph line stayed paragraph text in the shared renderer | It starts a block, as in Notebooks |
| Notebooks showed `:::warning Before deleting` and `:::Warning` as plain text | Both render: the title is the visible heading, and the type takes any letter case |

Move a block out of a list, or end it with a bare `:::` line, to keep it
rendering. See [Markdown content](/en/ui/content/markdown#info-blocks) for the
exact rules.

## A quote that starts with a word in brackets is an info block

A quote whose first line starts with `[!word]`, such as `> [!NOTE]` or
`> [!recipe] Pancakes`, is an [info block](/en/ui/content/markdown#info-blocks)
in every application that shows Markdown. Before, it was an ordinary quote
that showed the brackets. `:::note` and the other older blocks look as before,
and no stored text changes.

To keep such a quote, write a backslash before the bracket: `> \[!NOTE]`.

A renderer that calls `scanMarkdownInfoBlock()` line by line now also gets a
block for such a quote. Pass the new `word` on to `renderMarkdownInfoBlock()`;
without it, the block looks like its `type`.

## Notices have one calm look

`NoticeCard` from `@k2b/ui` has one appearance: a light tint of its tone, no
icon, and neutral text. Its API and appearance stay unchanged. Markdown
callouts now show a type icon and a title in the tone colour. Code that used
the removed API stops type-checking; update it as follows.

| Old | Current |
| --- | --- |
| `NoticeCard` without `tone`, shown as a warning | Set `tone="warning"` where a warning is meant; without `tone` a notice is now `neutral` |
| `NoticeCard` `icon` | Removed. Name the state in `title` instead |
| `NOTICE_CARD_ICONS` | Removed |
| `NOTICE_CARD_CLASSES.inner` and `.icon` | Removed. Put the title and body directly in the root |
| `markdown.render()` and `markdown.renderSync()` option `{ notices }` | Removed. Every Markdown callout shows a type icon and tone |

Markdown callouts show a decorative type icon and a tint, with the icon and
title in the tone colour. Body text stays neutral.
An explicit `:::warning Before deleting` title stays the visible heading. An
untitled callout names its type for screen readers only; sighted readers see
the icon and tint. Add a title where the type matters. See [Notices](/en/ui/feedback/blocks) and
[Use callouts](/en/ui/feedback/blocks).

## Venue objects no longer carry a calendar token

Venue objects in API responses, such as `GET /api/venue/venues`, and the
`cld venue` output no longer include `icalToken`. The venue-wide token had no
route since calendar links became personal, but every reader of a venue
received it. A person's calendar link comes from `GET /api/venue/calendar/my`.
On startup, Venue drops the unused `venue.venues.ical_token` column, and an
older Venue image fails to start without it. To roll Venue back to an older
image, first restore the column; no backup restore is needed:

```sql
ALTER TABLE venue.venues ADD COLUMN IF NOT EXISTS ical_token TEXT UNIQUE NOT NULL DEFAULT encode(gen_random_bytes(24), 'hex');
```

Every venue gets a new token that no route accepts, and the next upgrade drops
the column again. See [Venues](/en/apps/venue).

## Widget response validation and budgets

Widget responses remain extensible: unknown fields are stripped. Safe relative
links and absolute HTTP(S) links remain accepted, while active schemes and
oversized or malformed payloads are rejected. Dashboard runs eight requests at
a time with 500 ms per started widget and a page budget derived from the number
of waves. See [Dashboard widgets](/en/docs/platform/dashboard-widgets).

## Workspace mobile navigation

The `AppWorkspace.SidebarMobileTrigger`, `SidebarMobile`, `SidebarMobileItems`,
and `SidebarMobileBody` slots and their prop types have been removed. There is
no compatibility renderer. Use `createNavigation` and let the host render
`Navigation`; Cloud applications bind it through `WorkspaceNavigationProvider`
or the SSR `WorkspaceNavigation` island. Keep `SidebarDesktop` for desktop.
See [Application shells](/en/docs/frontend/application-shells#supply-mobile-navigation).

## Application keyboard shortcuts

Register browser context commands with an optional `shortcut` instead of
application `hotkeys.create()` calls or window key listeners. Remove the old
registration when moving each action; retaining both executes it twice.
Shortcut-only event relays should call the existing command or search API.
See [Context command shortcuts](/en/docs/platform/search#context-command-shortcuts).

The portable UI package no longer exports `isSpotlightShortcut` or
`SPOTLIGHT_SHORTCUT*` constants. `SpotlightButton` has no implicit shortcut
label. Supply `shortcutLabel` only when the host actually owns that binding.
