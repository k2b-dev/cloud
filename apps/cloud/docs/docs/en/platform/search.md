---
title: Universal search
navTitle: Universal search
section: Platform services
order: 560
description: Project focused application Queries into the shared Cloud search.
tags: [search, capabilities, authorization]
updated: 2026-12-22
---

# Universal search

Universal Search is an optional projection of ordinary capability Queries.
The application searches its own data and returns only resources the current
access subject may read. Cloud discovers live providers, fans out the query,
and either merges their results or streams each application's results as soon
as that application answers.

Signing and provider requests share one eight-second execution budget. Cold
signer preparation uses that same budget; there is no shorter signing timeout.
A failed or timed-out authority check returns an unavailable error, never an
unauthorized search.

Read [App capabilities](/en/docs/platform/capabilities) first for the shared
Type, Query, schema, result, registry, and authorization rules.

## Open applications

Global search also opens applications from the navigation catalog visible to
the current user. Type the localized app name, then press Enter or click the
result marked **App**. Administration appears only for administrators. Hidden,
unavailable and internal applications are not added. An empty global search
keeps its existing start state.

An application's `nav.href` supplies its destination. To add alternate names,
declare a `searchLinks` entry at that exact href and put the aliases in
`keywords`:

```ts
nav: { href: "/tools", section: "more" },
searchLinks: [
  { label: "Tools", href: "/tools", keywords: ["utilities", "werkzeuge"] },
],
```

Cloud merges that entry into the app result, so the destination appears once.
The localized app name supplies the displayed title and the application icon
supplies its icon. Keywords can include terms in multiple languages. Localize
the entry's label through the existing search-link presentation catalog.

Exact app names and aliases rank before word starts, substrings and conservative
whole-name typo matches. Ranking takes the best matching name or alias; adding
more keywords does not add scores. Global typo matching requires at least four
characters, at least 80% similarity and no more than one edit (two from eight
characters). Descriptions do not participate in app matching. Distant or short
fuzzy matches are omitted so unrelated app entries do not crowd out content.
Matching app and page links appear immediately before streamed resources;
arriving resources preserve their position and keyboard selection.

App launchers belong only to global navigation. Application, resource and tag
contexts retain their existing behavior. Launchers are not resources, never
appear in resource pickers or `/api/search`, and grant no access to their
destination routes.

## Add static page links

For utility pages such as a QR generator, add `searchLinks` to `defineApp()`:

```ts
searchLinks: [
  {
    label: "QR code generator",
    description: "Turn links and text into QR codes.",
    href: "/tools/qr",
    icon: "ti ti-qrcode",
    keywords: ["qr", "barcode", "scan"],
  },
],
```

These links appear only in the global search dialog, above the resource
results: they are matched in the browser and show at once, so application
results that arrive later never push them down. Cloud includes them when the app is visible in the user's navigation
catalog. For static pages, the browser matches every search word against the label, description, and keywords,
ignoring case, after at least two characters. An explicit application context also shows
its static links for an empty query and uses fuzzy matching. Resource contexts
and tag searches omit static links.

Use same-origin paths and public page labels. Destination routes still enforce
their own authorization. Localize labels with
`presentation.translations.<locale>.searchLinks`, keyed by `href`, and include
alternate search terms in `keywords`.

An optional plain-text `description` appears below the result title and in its
preview. Localize it with
`presentation.translations.<locale>.searchLinkDescriptions`, also keyed by `href`.
Both labels and descriptions fall back through the requested locale to the base
declaration. Links without descriptions continue to work.

Static links create no agent capabilities or resource readers and do not appear
in `/api/search` or resource pickers. Use a search Query for dynamic application
data instead.

## Add a search Query

An app may expose multiple Queries through Universal Search. Each must use the
exact shared input and data schemas. Add the Queries to the application's
`src/capabilities.ts` module. The surrounding capability declaration still
owns the resource Type; the excerpt below shows only the search-specific part.

```ts
import { defineCapabilities } from "@k2b/cloud";
import {
  UniversalSearchDataSchema,
  UniversalSearchInputSchema,
} from "@k2b/cloud/contracts";
import { ok } from "@k2b/stdlib";

export const inventoryCapabilities = defineCapabilities({
  protocolVersion: 2,
  types: {
    item: {
      title: "Inventory item",
      description: "One item in the inventory catalog.",
    },
  },
  queries: {
    search: {
      title: "Search inventory",
      description: "Find visible inventory items by name.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        tags: [
          {
            tag: "inventory",
            title: "Inventory",
            description: "Search inventory items.",
            aliases: ["stock", "sku"],
          },
        ],
      },
      run: async ({ query, limit }, context) => {
        const items = await inventory.search({
          query,
          limit,
          accessSubject: context.accessSubject,
        });

        return ok({
          data: items.map((item) => ({
            ref: { type: "inventory.item", id: item.id },
            title: item.name,
            preview: `${item.quantity} in stock`,
            icon: "ti ti-package",
            priority: 7,
            metadata: [{ label: "Type", value: "Inventory item" }],
            links: [
              { rel: "open", href: `/app/inventory/items/${item.id}` },
            ],
          })),
        });
      },
    },
  },
});
```

Add a canonical reader separately when clients must also load a known item by
its ref. Pass the declaration to `app.start({ capabilities, fetch })` as
described in [App capabilities](/en/docs/platform/capabilities).

## Follow the search contract

`UniversalSearchInputSchema` provides:

| Field | Meaning |
| --- | --- |
| `query` | User-entered text; may be empty when a facet narrows the search |
| `tags` | Canonical facets supported by this Query |
| `limit` | Maximum results this provider may return |
| `scope` | Optional `CloudResourceRef` identifying the resource whose contents to search |

Each returned resource must:

- use a Type declared by the app;
- have a stable [public resource ID](/en/docs/data/public-resource-identifiers);
- include at least one root-relative `open` link;
- contain only information the current access subject may read;
- stay within the requested limit.

Cloud preserves each structured `CloudResourceRef` in the merged result. If
the referenced Type advertises a canonical reader, the search result's
`ref.id` must work unchanged as that reader's required `id`. A consumer can
therefore keep the ref and resolve the current reader later without storing a
Capability name.

Searchability does not require a reader. A Type without one may still return a
navigable search result with an `open` link, but consumers must not present it
as programmatically readable. Search and read remain separate Queries: search
finds bounded resource views; the Type's reader loads one known resource.

Use `context`, `preview`, `icon`, `location`, `priority`, and `metadata` only
when they help identify the resource. `location` names where the resource lives
as the caller sees it, such as a mailbox, a base, a notebook, or a folder path
(one line, at most 200 characters, no date);
the global search's preview head reads "Record in Invoices 2026 · 12.11.2026". A `preview` semantic link lets Cloud load a
separate preview surface. A result row shows `context` below the title, or
`preview` when there is no `context`; the details show every `metadata` entry
and the `preview` in the resource picker. The global dialog fallback shows
facts without an additional preview paragraph.

A mixed-type lookup sets each resource view's optional `tag` to that row's
canonical search tag, such as `note`, `notebook`, `task`, or `event`. Cloud
preserves it rather than assigning the lookup Query's first tag to every row.
Ordinary searches without a row tag continue to use their Query's first tag.

Give a date in `metadata` a `format` instead of formatting it yourself:
`date` takes `YYYY-MM-DD` or RFC 3339, and `date-time` takes RFC 3339 with an
offset. Cloud shows the value in the reader's locale and time zone, and the
first dated entry also appears as a short date at the end of the result's row:

```ts
metadata: [
  { label: t.sender, value: "Anna Berger" },
  { label: t.date, value: message.receivedAt, format: "date-time" },
],
```

Set the optional `group` to a localized label when one app has distinct result groups.
Cloud keeps those groups together within the app; omitting it uses the app name.

Return results in the order the app ranks them, for example newest first.
Cloud keeps that order within one priority and asks for one result more than
it lists, so return up to `limit` results whenever there are that many.

Give a result `priority: 0` when it should stand below what every other
application found. Use it for results that a person seldom means when the same
word names something of their own: the settings of the account do this, so the
note "Passkeys for the office" stands above the setting "Passkeys". A result
without a priority is an ordinary result.

Tags and aliases help users and agents discover providers. They are not
permissions. Use stable, lower-case values without `#`, and keep each meaning
unique within the app.

Prefer one focused provider per stable resource kind when that removes
app-local routing or result-merging code. Keep one provider when tags are only
facets or aliases of the same search. Cloud discovers every opted-in Query
directly from the live capability manifest; apps do not register a separate
search wrapper. Merged results are capped per app, so multiple focused Queries
do not give one app a larger share of the global result set.

## Offer Actions on a result

A result may name up to three of its app's own Actions in `actions`, such as
**Reply** on a message or **Record payment** on an invoice. The global search
offers them in the dialog footer and runs them as the
person through the normal Action pipeline, with the result as the Action's
`target`:

```ts
{
  ref: { type: "billing.invoice", id: invoice.id },
  title: invoice.title,
  links: [{ rel: "open", href }],
  actions: [
    { action: "invoice.pay", input: { amount: invoice.open }, label: "Zahlung erfassen", icon: "ti ti-cash", primary: true },
    { action: "invoice.remind", input: {} },
  ],
}
```

- `action` is the local id of an Action of the same app whose `target` is the
  result's Type; `input` is its input without the target. Cloud leaves out any
  other entry and logs a warning.
- `label` is short words in the caller's locale; without it the Action's
  title shows. `primary` marks the one main Action, which Cmd/Ctrl+Enter runs.
- The Action's policy decides whether Cloud asks first. A `silent` Action
  runs at once. An Action whose policy asks, and one without a policy that is
  `destructive` or `openWorld`, first shows Cloud's `ApprovalCard` with the
  Action's review in the preview; only a click approves it, never a key.
  Neither a click on a button nor a submitted form replaces that approval; see
  [Forms](/en/docs/platform/capability-views#forms).
- After the Action runs, a message shows the result's `summary`, or the
  Action's label without one, and the preview reads the result again. A
  preview whose form holds an entry stays as it is. Pressing the Action again
  sends the same idempotency key until the search answers anew; a refusal
  (4xx) starts a new request.
- To continue in an editor, return an `edit` link under `/app/<appId>/` in
  the Action result. For example, a reply opens the new draft for editing. The
  search follows this link only while the same hit is still in the preview. An
  `open` link alone leaves the person in the search. When a form in the search
  holds an entry, Cloud asks before it follows the link; a person who stays
  sees the message, and the next press sends the same request again.

## Authorize every result

The shared `/api/search` route requires a user-backed actor. The provider still
authorizes every resource with `context.accessSubject`; never return a result
and rely on its destination page to hide it later.

The same Query can also be invoked through the generic capability HTTP, CLI,
or MCP surface. Those calls follow normal capability authentication and may
use a service-account access subject. The application must handle the subject
types it supports explicitly.

Resolving a reader is not authorization. Consumers use the current live
manifest, and the owning app checks the current `AccessSubject` again when the
reader runs.

See [Resource authorization](/en/docs/identity/authorization).

## Keep app-specific search separate

Universal Search is a projection, not the only search operation an app may
publish. Add other Queries for app-specific list, filter, lookup, or exhaustive
traversal semantics when they have a stable cross-client use.

Cloud ranks results by app-provided priority after merging providers; results
with the same priority keep the order their app returned. Results without a
priority come after those with a higher one, and results with `priority: 0`
come last.
One provider failure does not fail the complete search: successful providers
still return partial results with HTTP 200 and `failedApps` identifies unavailable
sources. A shared registry or invocation
signer failure returns HTTP 503, not a successful empty result. Log provider failures
with [structured logging](/en/docs/platform/logging); the application's domain
database remains the source of truth.

## Stream results as applications answer

By default, `GET /api/search` answers once with the merged JSON response
above, for the CLI, MCP, and other API clients. A client that sends
`Accept: application/x-ndjson` receives one JSON object per line instead, in
this order:

| Line | Fields | Meaning |
| --- | --- | --- |
| `start` | `query`, `apps`, `providers`, optional `unsupportedTags` | The app catalog and the IDs of the applications that search |
| `provider` | `provider`, `status`, `results`, optional `more`, `ms` | One application finished; `status` is `ok`, `empty`, `timeout`, or `error`; `more: true` says it found more results than it listed |
| `done` | `status` (`complete` or `partial`), `count` | Every application has answered |

Each application named in `start` gets exactly one `provider` line, written
when all of its search Queries have finished, so a slow application never holds
back the others. Applications keep searching until the shared eight-second
budget ends; an application still searching then gets a `timeout` line.
`results` holds at most that application's provider limit, ranked by priority
in the application's own order; a streamed search has no merged top-30 list.
A search that reaches one application, through `app` or a resource scope,
accepts `limit` (at most 90) to list more of its results than the first 30. An application with
several Queries can report `timeout` or `error` together with what its other
Queries found.

Closing the response, for example because the user typed the next character,
cancels the providers that are still running. The response is sent with
`Cache-Control: no-store, no-transform` and `X-Accel-Buffering: no`; a reverse
proxy in front of Cloud must pass it through without buffering or compressing
it, or the browser receives every line at the end. Signing and registry
failures still return HTTP 503 before the first line.

## Search in the browser

Global search and the resource picker share one search: the same query, tags,
streamed results and previews, in two dialogs. Typing `#` shows matching
filters inside the result area; in the picker, **All filters** lists them too.
Suggestions list each canonical tag once and match its aliases. Enter or a
click applies a filter; Tab keeps normal focus navigation. A typed tag is
committed with whitespace. An unfinished tag does not trigger an
unsupported-filter warning.

The browser waits 200 milliseconds after the last keystroke before requesting
results. Pasting a search term starts the request immediately. During the wait,
Enter still opens a selected page or runs a selected command. If no result is
selected or the selection belongs to an earlier query, Enter starts the pending
search. Press Enter again to open the new result. Holding the key down cannot
open an incoming result.

Results are grouped by application, and each application's section appears as
soon as that application answers. New sections are appended below the ones
already shown, so nothing on screen moves and the keyboard selection stays on
its result. Matching pages and actions come first. An action that finishes
loading after results are on screen appears with the next keystroke instead
of pushing them down. Results with `priority: 0` wait until every other
application has answered, failed, or run out of time; then they are appended at
the end. A search that asks one application shows them at once. An application with more results than it listed offers
**Show more from Mail**, which lists its next 30 results below the ones already
shown and keeps the selection. After 90 results from one application, it asks
for a narrower search instead. When every application has answered, screen
readers hear “Search complete, 3 results”, followed by each application that
did not answer.

### The global search dialog

The global search is a wide dialog near the top of the window: the input with
its filters on one surface, the results on the left, the preview of the
selected result on the right, and a line of keys at the bottom. On the phone it
fills the screen.

- **Scope chip.** A search opened from an application
  (`requestGlobalSearch({ scope })`) shows the scope inside the input, such as
  **in: Notes**. Its × or Backspace in the empty input removes it; the search
  then covers every application again.
- **Empty input.** The list shows what the person
  [opened recently](#recently-opened), the newest one selected with its
  preview, and below it up to three actions: the page's own first, then the
  apps' new things such as **New mail**, each with its app's name.
- **Type chips.** Without a query, the chips under the input say where to
  search, named by the kind each app finds (**Chats**, **Tasks**); choosing
  one sets the scope. With a query they filter the rows on
  screen: one chip per application (named by its first search tag, such as
  **Chats**) with the number of its rows, or, in a scope, one per tag of that
  application (**Notes**, **Notebooks**). An application without rows is
  disabled while it has answered. The counts are the rows on screen, not a
  total.
- **Rows.** Each row shows the result's mark in its application's colour, its
  title, its date, and its `context` and `preview`; the words of the query are
  marked. An application that is still searching shows “searching…” in its head
  and two empty rows that hold its place; one that did not answer in time or failed shows
  why and **Try again**, which searches only that application and appends its
  results. “No results” appears only after every application has answered. It
  stands in the middle of the dialog and offers to clear the search, which keeps
  the focus in the field; in a scope it offers to search outside it.
- **Preview.** The selected result's reader
  [view](/en/docs/platform/capability-views#search-previews) fills the
  right column, the same blocks as in the Assistant. The browser asks for it
  150 ms after the person rests on a result, cancels the request before, keeps
  answers while the dialog is open, and holds the room while it loads. Without
  a reader view, on an error or without access, the preview shows the search
  facts. The footer keeps **Open** on the right, outside the scrolling
  preview. The main [Action](#offer-actions-on-a-result) sits beside **More
  actions**, which holds the other actions and **New tab**. If the app
  designates no main action, the first action gets a button without a
  keyboard shortcut. On a phone the action joins the menu. A pending approval has its own controls in the
  preview.
- **Split.** The seam between results and preview can be dragged between
  280 px and 55 % of the dialog; the arrow keys move it by 8 px (Shift 64),
  Home and End go to the limits, Enter or a double click resets it. The width
  is kept in the cookie `k2b-search-layout`, so the page renders the next
  search at that width from its first frame.
- **Keys.** ↑ and ↓ select, Enter opens the result in the current tab,
  Cmd+Enter (macOS) or Ctrl+Enter runs its main Action (opening it when it has
  none; an approval waits for a click), Shift+Cmd/Ctrl+Enter and a modified
  click open it in a new tab, and Escape closes the dialog. A click selects a
  result and shows its preview; a double click opens it. Actions and pages run
  or open on a click. The input keeps the focus throughout.
- **Phone.** A tap on a result shows its preview as a second step;
  **Back to results** or Escape returns to the list, **Cancel** closes the
  search.

### The resource picker

The picker keeps its own dialog. While applications are still searching, a
calm line below the results names them, for example “Files and Mail are still
searching…”, and an application that did not answer gets its own line with
**Try again**. A picker narrowed to one application has one state at a time:
searching, its results, or **Mail: no matches for “invoice”**. A click or Enter
selects a result; **Add** confirms it. While a new search waits for its first
application, earlier results remain visible but cannot be selected.

### Recently opened

Core remembers what each person opens from the search, for the empty input.
`POST /api/search/recent` with `{ "ref": { "type", "id" } }` records one
open; Core keeps the 20 newest references per person, stores no title, and
deletes them with the person. `GET /api/search/recent` lists the eight newest
as search rows, each described as the person when the list is shown. An
application whose search Query declares `lookup` describes all of its
references in one call, so a recently opened row has the same type, place,
context, date, and Actions as a search result. Any other application names
each reference through its Type's `reader`: the title, icon, context, and
`open` link that the reader returns now, without a place or Actions. A resource
the person can no longer read, a deleted one, and an application that fails or
does not answer in time are left out. `DELETE /api/search/recent` forgets
everything the person opened.

Grids bases, Files entries, notebooks and notes, and Spaces and their tasks
and events use lookup Queries. Notes and Space items keep their notebook or
Space as the location; Files entries keep their storage and parent folder.
Grids bases, top-level notebooks and Spaces name their application. Recently
opened rows show their resource kind and location instead of a content snippet.

### Describe known resources

A search Query that sets `lookup: true` also answers `input.refs`: up to 20
references of its own application. It returns the search view of each one the
caller may still read, in any order, and ignores `query`, `tags`, and `scope`.
A resource that is gone or no longer readable is left out of the answer. Build
both answers with one function, so a looked-up row never differs from a found
one:

```ts
universalSearch: {
  tags: [{ tag: "mail", title: "Mail", description: "Find messages." }],
  lookup: true,
},
run: (input, context) => (input.refs ? lookupMessages(input.refs, context) : searchMessages(input, context)),
```

At most one search Query per application declares `lookup`, so a lookup of an
application's resources is one request; Cloud refuses to compile or register an
application that declares more. Cloud sends `refs` only to that Query, and only
references of its application; a direct invocation that breaks either rule
fails with HTTP 400. A Query that declares `lookup` must use the current
`UniversalSearchInputSchema`. Keep the cost of a lookup independent of the
number of references: Mail runs its search once per mailbox, limited to the
asked mails, and pins that with a statement-count test.

## Open search from an application

Use the public browser entry point instead of building a separate navigation
Spotlight. The Cloud layout hosts one dialog across independent islands.

```ts
import { openGlobalSearch } from "@k2b/cloud/browser/search";

openGlobalSearch({
  scope: {
    ref: { type: "notebooks.notebook", id: notebook.shortId },
    label: notebook.name,
    icon: "ti ti-notebook",
  },
});

// App-wide search, including all resource kinds and static links of this app:
openGlobalSearch({ scope: { appId: "notebooks", label: "Notebooks" } });

// A list inside an app: one chip, no visible technical hashtag.
openGlobalSearch({
  scope: { appId: "assistant", tag: "assistant-project", label: "Projects", icon: "ti ti-folders" },
  query: "",
});

// Ordinary cross-app search:
openGlobalSearch();
```

The context is a removable chip. Removing it clears the application restriction
and tag filters while preserving the search text. Labels and icons are display
metadata, never authorization. Concrete scopes are not listed in filter
discovery. Reopening an existing dialog updates its context and focuses the
input. Pass `query` to replace the text too; omit it to preserve the current text.
Calls made before the layout's islands mount wait for the host; only the latest
request is retained, with a bounded wait and visible failure if it cannot open.
On public pages, signed-out users can search the navigation links visible to
them, such as Tools. The layout does not call the authenticated resource-search
API for these users.

A scope may name `filters`: other places of the same kind the person may
switch to, at most `SEARCH_SCOPE_FILTERS` (12), each `{ ref, label }`. The
global search shows them as one row of chips after **All**, each with the number
of rows on screen that live there: a chip keeps the rows whose `location` is
its `label`, as the type chips do, and starts no search of its own. Mail opens
the search in all of Mail this way, with the person's mailboxes as chips and
each mail's mailbox as its `location`. `filtersLabel` names the row
("Mailbox"; "Place" by default). Like the label, a filter is display metadata: the
provider still checks every search. A search that shows no chips ignores
`filters`.

```ts
openGlobalSearch({
  scope: {
    ref: { type: "mail.mailbox", id: open.id },
    label: open.name,
    icon: "ti ti-inbox",
    filters: mailboxes.map((mailbox) => ({ ref: { type: "mail.mailbox", id: mailbox.id }, label: mailbox.name })),
  },
});
```

### Choose the right context

- Use `scope.ref` for the contents of a particular notebook, project, chat or mailbox.
- Use `scope.appId` for everything searchable in an application.
- Add `scope.tag` to select a list or search provider within that app, such as
  Assistant projects, all chats. Use a tag declared by that
  provider; the tag is part of the context, not another visible filter chip.

For example, use `tag: "assistant-project"` with the label **Projects**,
`tag: "chat"` with **Chats**. The Studio app search tag is retired.
Localize the label and give it the appropriate icon. Removing this single chip
removes both the application and provider restriction while keeping the text.

Do not put a technical `#tag` into `query` to replace an app's old Spotlight.
That produces an extra visible tag beside the app chip. `query` supplies search
text; a search context belongs in `scope`. Context commands use the same options
and replace the context in place without closing the palette.

The browser sends an app context tag as `scope_tag` together with `app`.
It is separate from user-entered `tag` filters: those cannot add a different
provider outside the context. Unknown or unsupported context tags fail closed
with HTTP 400. A tag context and a resource reference are mutually exclusive.
These are search restrictions, never authorization; providers still check access.

Search providers must return resources that their destination views allow the
user to open. Contacts search follows the same address-book membership checks
as its regular search endpoint, including for platform administrators.

A search Query declares the **local resource types** whose contents it accepts:

```ts
universalSearch: {
  tags: [{ tag: "note", title: "Notes", description: "Find notes." }],
  scopeTypes: ["notebook"],
},
```

The Type must exist in the same capability declaration. Cloud selects only
providers that accept the qualified scope type. HTTP requests carry
`scope_type` and `scope_id` together; both are forwarded as `input.scope`.
Opaque IDs keep their casing. The provider resolves the public ID, authorizes
the containing resource against the current access subject and credential
binding, and filters the existing search service. An invalid or inaccessible
scope must never become an unscoped search. Direct capability invocations also
reject scope types that the Query does not declare.

Build search providers with the shared input schema. Live manifests are
checked against it; a provider built before `refs` existed keeps its earlier
input and stays valid, without lookups. This change needs no data migration.

### Preserve application navigation

Register a handler once in the active view and dispose it on unmount. Registration
replaces the previous handler, including across separately bundled islands.

```ts
import { registerSearchNavigation } from "@k2b/cloud/browser/search";
import { onCleanup, onMount } from "solid-js";

onMount(() => {
  onCleanup(registerSearchNavigation(async ({ href, ref }) => {
    if (!canOpenInCurrentView(href)) return false;
    await openInCurrentView(href, ref);
    return true;
  }));
});
```

`href` is always available; static navigation links have no `ref`. Return `true`
after handling the target, or `false` to use document navigation. A rejected
handler keeps search open with an error; it does not force a reload. Reuse the
application's existing save guards, history, and view-state logic. Being in the
same application alone does not mean a route supports navigation without reload.
The handler also applies when search was opened through the global shortcut.
Modified clicks and Shift+Cmd/Ctrl+Enter bypass the handler and open a new tab.

The browser bridge uses document-local events, not shared Solid context or
cross-tab channels. Keep navigation and resource selection separate: link
insertion, move targets, version comparison, and other pickers still return a
selection rather than navigating. Embedded list filters keep filtering their
current view.

## Let a user choose a Cloud resource

Use `openCloudResourcePicker` from
`@k2b/cloud/browser/resource-picker` when an application needs a
stable `CloudResourceRef` selected from any searchable Cloud application. The
picker groups the existing Universal Search results by their owning app,
supports tag filters, and returns the resource view after the user selects
a result and confirms with **Add**. Its search code loads when the picker
opens, so a page that only offers it stays small; if that code cannot load,
Cloud shows the reload notice and the picker resolves `undefined`. Store the
structured `ref`; treat its title, preview, and links as presentation data.
Set `requireReader` when the consumer must resolve the selected resource later,
as AI Project references do. Set `resourceType` to list only resources whose
`ref.type` matches that type, for example `"spaces.space"`. This filters picker
results in the browser; the consumer still authorizes the chosen resource.

Pass `scope: { appId, tag?, label, icon? }` to narrow the search on the server
to one app and, optionally, one of its search tags. The removable chip shows
`label` and `icon`; `scope` takes precedence over `initialAppId`.
Alternatively, pass `scope: { ref, label, icon? }` to search within a resource
context supported by its provider. A `spaces.space` ref finds that Space's
tasks and events; a `notebooks.notebook` ref finds that Notebook's notes.
The resource scope takes precedence over `initialAppId`. Removing its chip
widens the search; the consuming service still checks container membership.
An unavailable scope fails instead of searching every resource.
Pass `query` to prefill the search text. An app or resource scope starts searching at once,
even with empty text. Server filtering by app and tag happens before the
per-app result limit, so other resource kinds do not crowd out matching
results as they can with the browser-only `resourceType` filter.
`requireReader` still applies within the scope.

```ts
import { openCloudResourcePicker } from "@k2b/cloud/browser/resource-picker";

const selected = await openCloudResourcePicker({
  title: "Add Cloud reference",
  excludeRefs: currentReferences,
  requireReader: true,
});

if (selected) await saveReference(selected.ref, selected.title);
```

The shared `/api/search` route accepts one optional `app` query parameter to
limit provider fan-out and returns the searchable app catalog with each
response, including canonical tag names, titles, descriptions, and aliases.
Tag presentation follows the request locale. The browser uses this catalog for
both search dialogs; there is no application dropdown. `initialAppId` still
starts a picker within one application, shown as a removable scope chip.
`require_reader=true` removes navigation-only resources before
result limits are applied. An empty unscoped request returns only the app
catalog without calling providers. The picker owns this platform-specific
discovery UI; `@k2b/ui` remains independent of Cloud applications and resource
contracts.

### Insert resources from a composer

Every app's search tags appear under **Insert** in a composer's slash menu
once someone types their word. The translated title names the row; the tag,
aliases, title, and app name are search words. Translate tag titles in
`presentation.translations` under `searchTags`. Write aliases in German and
English, for example `"tabelle"` and `"table"`, because aliases are not translated.
Core's `profile` tag is the exception: a setting of the account is a place to
open, not content to insert, so no composer lists it.

Name a tag that stands for one kind of resource after that Resource Type's
local ID, for example the tag `note` for `notebooks.note` and `contact` for
`contacts.contact`. A narrowed slash list such as `/notiz q3` then also lists
the person's recently sent references of that type above its search row.
References of other types appear only in unscoped search. Tags that filter rather than
name a type, such as `urgent`, never match. Spaces' `task` tag finds
`spaces.item` resources, so recent tasks appear only in unscoped search.

Use `cloudInsertMenu` from `@k2b/cloud/browser/composer-insert` to build the
rows, scopes, and fallback for `Chat.Composer`. Enter opens the resource picker
narrowed on the server to the app and tag, with `requireReader: true`. Tab
narrows the slash list. A selection returns `{ mention }` for the token's place;
cancelling keeps `/…`. Supply `mention` to build the reference your draft stores,
and `excludeRefs` to omit resources already in it.

`createCloudComposerCatalog()` gives one composer its tags and Commands from a
catalog load shared by every composer on the page. Call `catalog.ready(query, search, locale)`
at the start of each `searchCommands` run. The first run of a menu opening,
identified by `search.opening`, starts the load, so no keystroke sends a request.
A successful load stays cached for the page; a failed one is retried at the next
opening and keeps the previous tags. Only typed text outside a scope waits for
the load, so a tag word does not settle as **Nothing found** before its tag
arrives. The overview and scoped searches do not wait, and after a failed load
no search waits again. Each catalog page has a 15-second deadline.

The catalog leaves out the tags of apps that declare no resource reader,
because a picker with `requireReader: true` can show none of their results.
An app without a reader can still contribute Commands.

`catalog.commands()` contains localized Commands that accept an empty input,
belong to apps in the person's navigation, and belong to a different app than
the composer. `catalog.state()` starts as `"loading"`, becomes `"ready"` after
success or `"failed"` after failure. A new opening after failure starts one
fresh shared load and returns to `"loading"`.

Use `cloudCommandMenu` from the same import to build **Open in apps** rows.
Pass its `pending` to the last section: three placeholders reserve its end in
the overview, one while searching. The failed catalog offers a persistent
retry row that starts another opening. The row's `before(draft, signal, follow)` must save
`draft.value` and `draft.mentions`, which already leave out `/…`, together with
the attachments, through your revisioned draft path. Read `returnTo()` after
saving, so a newly created chat can supply its path. The signal comes from the
composer and aborts when the opening ends without leaving the page: the person
closed the list, or opening failed. The token is then still on screen, so save
the live draft again. If `before` creates a chat that the composer then shows,
call `follow()` right before creating it; otherwise any chat change cancels the
opening. Preserve later edits once that signal aborts.

`openComposerCommand(command, { before, returnTo, signal, locale })` provides
the same save-then-open behavior for a custom row. A rejected `before()` reaches
the composer status line and opens nothing. An invalid return path throws. If
Command resolution fails, the row shows the app's unavailability only when the
app cannot be reached; otherwise it shows the resolver's message. It stays open
in either case. If the Command code cannot load, the row keeps the token and
the reload notice offers a reload. `signal()` is read after saving: once it
aborts, for example because the person left the chat, the row ends without
opening anything. After navigation, the target app owns error feedback and
chooses whether to use `returnTo`.

```tsx
import { cloudCommandMenu, cloudInsertMenu, createCloudComposerCatalog } from "@k2b/cloud/browser/composer-insert";
import { Chat, type ChatCommandDraft, type ChatMention, useLocale } from "@k2b/ui";
import { createMemo, createSignal } from "solid-js";

export function ResourceComposer(props: {
  saveDraft: (draft: ChatCommandDraft) => Promise<void>;
  returnTo: () => string | undefined;
}) {
  const locale = useLocale();
  const [text, setText] = createSignal("");
  const [mentions, setMentions] = createSignal<readonly ChatMention[]>([]);
  const catalog = createCloudComposerCatalog();
  const menu = createMemo(() =>
    cloudInsertMenu({
      locale: locale(),
      tags: catalog.tags(),
      section: "insert",
      mention: (item) => ({ id: `resource:${item.ref.type}:${item.ref.id}`, name: item.title, data: item.ref }),
    }),
  );
  const apps = createMemo(() => cloudCommandMenu({
    locale: locale(), commands: catalog.commands(), state: catalog.state(), section: "apps",
    before: props.saveDraft, returnTo: props.returnTo,
  }));
  return (
    <Chat.Composer
      value={text()}
      onValueChange={setText}
      mentions={mentions()}
      onMentionsChange={setMentions}
      commandSections={[
        { id: "insert", label: "Insert" },
        { id: "apps", label: "Open in apps", pending: apps().pending },
      ]}
      commands={[menu().insert, ...menu().tags, ...apps().commands]}
      commandScopes={menu().scopes}
      commandFallback={menu().fallback}
      searchCommands={async (query, _signal, search) => {
        // Starts this opening's catalog load; typed text outside a scope waits for it.
        await catalog.ready(query, search, locale());
        return [];
      }}
      onSubmit={(input) => {
        console.log(input.text, input.mentions);
      }}
    />
  );
}
```

Compose these rows and scopes with your own commands. Pass their scope words as
`reservedWords` so a catalog tag cannot claim them. `reason` disables the insert,
tag, and fallback rows with a visible explanation, such as a full message.
Use `ownReaders` only for a resource type your composer reads itself, for
example `{ "inventory:item": "inventory.item" }`, and add that tag to
`tags` yourself when its app has no reader. That tag's picker then lists only
this type, also without a Cloud reader, even after the person removes the scope
chip. A word that two tags share narrows to neither, so it
does not become a scope word.
The example stores the reference in `attachment.data`; adapt that value to your
application's draft format and persist the submitted mentions.

## Actions in the global palette

The global search also discovers [Commands](/en/docs/platform/capabilities#open-an-interactive-flow-with-commands).
Click **Actions** or type `>` to browse them. Ordinary text searches show
matching actions after resource and page results. Only Commands whose input
schema accepts `{}` and whose app is in the person's navigation appear globally.
The palette keeps the current app's Commands. Navigation is discoverability,
never authorization: the target page still checks access. Other Commands remain
callable with explicit input. Resource pickers never show or execute Commands.

Register useful actions for the currently visible resource from its island:

```ts
import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import { createEffect, onCleanup } from "solid-js";

createEffect(() => {
  const contact = currentContact();
  if (!contact?.emails.length) return;
  onCleanup(registerContextAwareCommand({
    id: `contact.${contact.id}.email`,
    title: `Compose email to ${contact.name}`,
    description: "Opens Mail with this contact as the recipient.",
    icon: "ti ti-mail-plus",
    scope: "selection",
    action: {
      command: "mail.compose",
      input: { contact: { type: "contacts.contact", id: contact.id } },
    },
  }));
});
```

Alternatively, `action` may be a local function that opens existing UI or calls
the same permission-aware mutation as a visible button. Bind the target in the
registration and remove the entry when the resource changes, disappears, or
becomes unavailable. Avoid ambiguous labels such as “Edit” without a target.
Use the application's normal locale catalog for these labels.

Set `scope: "selection"` for actions on the currently selected object. Page-level
actions, such as creating a note or searching a notebook, omit it (the default
is `"page"`). Selection actions appear first in the palette.
Within each scope, registration order is preserved: register the most useful
actions first. This affects presentation only; it never resolves a shortcut
conflict or grants permission. Remove selection actions when the object closes.

Up to three context actions appear before typing, in both the global and
app-scoped search. The Actions view exposes the full list. Cloud's own shell
commands, such as **Hide sidebar** and **Privacy screen now**, apply on every
page: they form the group **Cloud** ahead of the page's actions and show in the
Actions view or when typed. Set optional `keywords` on a context command for
more words the search matches, such as English terms on a German page. Actions are never
implicitly selected in an empty search: click them, or select with
an arrow key before pressing Enter. Typing a filter after `>` selects the first
matching action for Enter. Asynchronous catalog updates preserve the selected
target; removing that target clears the selection. Shift+Cmd/Ctrl+Enter opens linkable
Commands in a new tab and leaves the palette open; local functions cannot open in a new tab.

### Write distinct action titles and useful descriptions

Apply these rules to both global Commands and browser context commands:

- Make the title understandable on its own. Name the action and its scope;
  use **Search all chats** and **Search this chat**, rather than distinguishing
  them only by **Chats** and **Chat**. Do not rely on icons or shortcuts to
  tell similar actions apart.
- Use the description to add information: which content is searched, which
  resource is affected, or what opens next. Never repeat the title or describe
  the underlying API.
- Include the current resource name when it helps identify the target. Keep
  titles short and put longer names in the description. Update both with the
  active context and localize them through the application's message catalog.

| Title | Description |
| --- | --- |
| Search all chats | Find titles and messages in your Assistant chats. |
| Search this chat | Find messages in “Daily planning”. |
| New chat | Start a conversation with the Assistant. |
| Compose email to Alex | Opens Mail with this contact as the recipient. |

The first two titles become **Alle Chats durchsuchen** and
**Diesen Chat durchsuchen** in German. Preserve that distinction in every locale.

### Search actions

A context command can change the search context without closing the palette:

```ts
action: {
  search: {
    scope: {
      ref: { type: "assistant.chat", id: chat.id },
      label: chat.title,
      icon: "ti ti-message",
    },
  },
},
```

This reuses `GlobalSearchOptions`. The palette clears the action query, applies
its removable scope and focuses the existing input. An optional `query` supplies
initial search text. Triggering the command through its shortcut opens the same
global search host. Search actions do not navigate, open a second dialog or
support opening in a new tab. Resource-result links still support Shift+Cmd/Ctrl+Enter.
Describe what the search finds instead of repeating the action title.

### Context command shortcuts

Set an optional `shortcut` on a browser context command, for example `"e"`,
`"mod+shift+k"`, or `"mod+alt+n"`. `mod` means Command on macOS and Control
elsewhere. Commands in the server capability catalog do not declare shortcuts.
Cloud's layout owns keyboard dispatch; applications must not add a separate
shortcut listener or registry.

The search palette displays the same currently registered
shortcuts. Duplicate command IDs are unavailable until ownership is unique.
Conflicting key combinations remain clickable commands but have no active
shortcut or shortcut label until the conflict disappears. Remove registrations
with their Solid owner and re-register when the target or permission changes.

Unmodified shortcuts do not run in editable fields. Registered Control/Command
combinations take priority over editor bindings; all other editor keys remain local.
Events already prevented by another capture listener are ignored. Application shortcuts do
not run behind an open dialog. The universal search shortcut and the privacy
screen's `mod+.` remain available. A shortcut on `.` matches the character
with or without Shift, because some layouts, such as French, need Shift for it.
Repeated and IME composition events are ignored. The palette and keyboard share
live ownership checks, prevent concurrent execution of one registration, and
show an execution error once. Never bind destructive or send actions to casual
single-letter shortcuts.

Editor formatting and component navigation, such as arrows within a Kanban
board, stay with their component. They are not application commands.


Use consistent meanings across applications:

| Shortcut | Meaning |
| --- | --- |
| `mod+k` | Global search, owned by Cloud |
| `mod+shift+k` | Search the current context |
| `mod+alt+n` | Create in the current context |
| `e` | Edit the selected object, when applicable |
| `r` | Reply to the selected conversation |
| `d` | Mark the selected object done or reopen it |
| `m` | Assign the selected item to yourself |

Choose one live owner for each shortcut. For example, Assistant gives
`mod+shift+k` to **Search this chat** while a chat is open; **Search all chats**
remains clickable and only owns the shortcut outside a chat. Do not register
both and rely on mounting order to choose. Spaces uses `mod+alt+n` for a new
event in calendar view and a new task in other views.

Not every action needs a shortcut. Keep destructive operations and sending
behind their existing confirmation or compose flow. Describe the target and
outcome, such as “Reply to the sender of ‘Invoice’”, rather than repeating
“Reply” as the description. Display only shortcuts that are actually active;
do not hard-code an old key in button labels or accessibility attributes.

## Built-in application search contexts

Application search buttons reuse the global dialog. Removing the context chip
restores the global search without reopening the dialog.

| Entry point | Search context | Results |
| --- | --- | --- |
| Assistant project | `assistant.project` with the public project ID | Your chats in the selected project, matched by title and message content |
| Mail mailbox | `mail.mailbox` with the public mailbox ID | Messages and attachments in that mailbox, newest first |
| My account | Core with the tag `profile` (also `#profile` and `#profil`) | The settings of your own account, by name and page. Without the tag, they stand below the results of all other applications. A person in the browser or in the mobile app finds them; API keys, OAuth clients, the Assistant and background work get none |
| Accounts | Accounts app context | Groups; administrators can also find users and service accounts |

Project and mailbox scopes are hidden contexts, not additional discoverable
tags. Providers authorize the resource before searching and apply its scope
before the result limit. An unavailable context fails instead of searching
all resources. Accounts uses Core's existing entity access rules. The
Capabilities provider caches public catalog presentation for 30 seconds per
supported locale; it never caches execution permissions. Its low-priority
results open the inspector and do not invoke an operation or duplicate Commands.

### Test application search and context actions

Use `@k2b/cloud/browser/testing` in browser-environment tests after mounting an
application island:

- `collectContextAwareCommands()` returns the currently registered actions.
- `contextCommandsWithShortcuts()` applies the same shortcut conflict rules as
  the palette.
- `registerGlobalSearchHost(handler)` captures search requests; call its returned
  cleanup function after the test.
- `readWorkspaceNavigation()` reads the active application's mobile navigation.
- `attachTestCommandShortcuts()` attaches the Cloud layout's keyboard dispatcher
  in a fixture that mounts an island without the layout. A real key press then
  runs the action registered for it through `runContextAwareCommand()`, under
  the layout's [shortcut rules](#context-command-shortcuts): an arrow key
  reaches the focused element first; a field keeps its unmodified keys, while
  registered Control/Command combinations still run there; application
  shortcuts do not run behind an open dialog, while the search shortcut and
  the privacy screen's `mod+.` stay available; and a combination that two
  actions claim runs neither. Call its returned function to detach it.

Dispose the island and verify its actions disappear. Use the public
`runContextAwareCommand()` and `openCommand()` APIs to exercise execution. These
test probes do not replace application authorization or a real browser check.
