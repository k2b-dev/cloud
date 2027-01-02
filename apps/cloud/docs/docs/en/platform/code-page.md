---
title: Show a resource's Code page
navTitle: Code page
section: Platform services
order: 967
description: Mount the shared Code page at a resource so its administrators see automations, targets, refused calls, runs, versions and switch Code on.
tags: [code, ssr, ui, permissions]
updated: 2027-01-02
---

# Show a resource's Code page

An application whose resource type owns Code (`code.owners`) mounts the shared
Code page at that resource. The page reads Core's public `core.code.*` queries
and activation routes with the person's own credentials, so a built-in and a
third-party application get the same page. It never names an application, and
it never asks another application anything: foreign targets come from the
registry, by type and ID.

## Install prepared source for an owner

Applications that declare `code.owners` can supply prepared source through the
platform's `core.code.owner.project.install` Action. Import
`codeOwnerProjectInstall` and `CodeProjectSourceSchema` from
`@k2b/cloud/contracts`, then call it with the person's credentials through
`invokeCapabilityWithDataSchema` from `@k2b/cloud/capabilities/server`.
Its input is `{ owner: { type, id }, title, entry, files }`; `files` maps relative
paths to source strings. Its result is `{ codeId, versionId }`.

Publish the owner and its manager grant first. Core requires a Cloud member who
currently manages that owner, initializes its Code through the ordinary authoring
contract and checks and submits the immutable first version. Normal source limits,
app policies and version approval rules apply. This Action is unavailable to Code
and unattended callers. It creates no target grants, approves no version and
activates nothing. Mount this shared page so the person can complete those steps.

Repeating the same source returns its existing receipt. Different saved source
returns a conflict and preserves the existing project. A failed check can leave
an initialized project without a version; the application must retain its source
and offer a visible retry. A source-only archive must bind `owner` again and must
never carry accounts, grants, approvals or activation into a new installation.

## What people see

The page shows what the Code does, in words. It shows no source except in the
editors' **Code** tab. Targets are named for the person who reads them, or by
their type ("a space you cannot see").

- **Head:** the state, place and active version, followed by **Open** when
  the active version has a page. Open goes directly to its home page; the arrow
  lists other pages and, for editors, **Run now**. Without pages, one runnable
  automation starts directly; several open a menu with their titles and timing.
  Menus become a sheet on phones. **Change with <panel>** is secondary unless
  the Code needs attention or has no launch action. A waiting version keeps the
  launch action secondary. Paused editors get **Resume automations**. A manual automation pause
  keeps **Open** and page links available; a policy pause or revoked version
  keeps them unavailable. The **…** menu offers **Pause automations**
  or **Resume automations**, **Copy handle**, **Copy link** and, for editors, **Get the source
  locally**, which shows the `cld code pull` command.
- **Tabs** in one row: Overview, Runs, Secrets (editors), Versions and Code
  (editors). The tab is in the address (`?tab=`), so reload and back return to
  it.
- **Overview:** the description Gustav wrote for the version, marked as not
  checked by Cloud; the situation (next run, last run and a strip of the last
  30 runs, each a link to its run); **What it did for you** this week, with
  counts and the last effects (resource Code only; the page reads each
  effect's target with the reader's own rights, at most six, and names and
  links only what they may open); **When it runs** with
  **Run now**; and **What it may do** (apps, internet and its own data in one
  list; a target is named and linked only when the reader may open it, read
  the same way as the effects). A newer version that waits shows the shared approval frame above the
  situation. When the last run failed, a notice says what happened and what
  to check. Run updates arrive live; see [Follow run updates](#follow-run-updates).
- **Runs:** a list with filters (all, failed, skipped) and a detail that says
  in words what happened. One `RunLog` combines its state, planned steps and
  output; the state appears in its head once. Output starts open for Code
  managers and stays hidden from readers. SSR supplies the initial entries;
  the island follows only the selected run and owns its clock and recovery.
  A failed run explains its reason and offers **Run
  again …**, which first shows what the run already changed. No run number or
  function name appears.
- **Secrets (editors only):** each secret, the address that may receive it,
  **Stored** or **No value** with what that means, and the dialogs to enter,
  replace or delete a value. Never the value. See
  [Code secrets](/en/docs/platform/code-secrets).
- **Versions** shows a timeline with each version's number, state, time, and
  author when known. Select a version to see changes to access and triggers,
  Gustav's description and examples. The address `?tab=versions&version=<id>`
  opens that version. Selecting a version leaves the running version unchanged.
- **Code (editors only):** the source of the switched-on version, read only,
  in a fixed-height field that scrolls. **Compare with** chooses an earlier
  version and shows the difference with its added and removed lines; the files
  stand in the field's bar. File and comparison are in the address
  (`?tab=code&file=…&compare=<version>`). Readers and Cloud admins without the
  editor right get no tab, and `?tab=code` opens the overview for them; Core's
  `code.source.tab` query refuses them too.
- **Switch on:** a dialog lists every operation at every target the version
  needs, starts Core's durable activation and shows its result. Phone sessions
  and non-interactive credentials see why they cannot switch on.

Only people who manage the owner and editors or readers of the Code see the
page. Readers can open pages, but cannot start runs or change Code; runs hide their calls. Every part that
cannot load shows an error with a way to try again, and says that loading
changes nothing about the automation.

Automation names use the optional reviewed `entrypoints[].title`. Without a
title, an event reads by its title and place, a page by its method and path,
and a schedule by when it runs ("Mondays 08:00", or a one-time date and time
with its zone). Anything else shows its entrypoint identifier. Switch-on
dialogs, the chat version card and Administration › Code use the same names.
A run reads by the title from its own version, else as the listed automation
with the same entrypoint, else by its identifier.

Server read models and browser surfaces share `describeCodeSchedule(cron, locale)`
and `describeCodeTiming({ cron?, at?, timeZone? }, locale)` from
`@k2b/cloud/code/schedule`. The latter formats a one-time instant with its
zone, otherwise the repeating schedule, or returns `null` without a schedule.
Unrecognized cron shapes stay verbatim. These pure helpers need no SSR runtime;
the existing `@k2b/cloud/ssr/code-schedule` entry re-exports the same functions.

A moment of a Code, such as a run, a decision or a switch-on, reads the same on
every Code surface through `formatCodeMoment(iso, { locale, timeZone, now? })`
from the same entry: "today, 15:28" on its day, "Sun, 11/15, 15:28" in the
current year, and the year only outside it. German reads "heute, 15:28" and
"So, 15.11., 15:28". `formatCodeDay` writes only the day ("Mo, 16.11."), for
lists such as a card's next run. The weekday words are fixed, so every surface
writes the same day the same way. Pass the server's clock as `now` when a page
renders on the server, so the server and the first browser render agree on
"today".

## Open pages and start runs

**Pages and routes** lists routes with **Copy URL**. **Open** appears
only for a non-public GET or ALL route without named path segments whose
checker metadata allows a page. The root route `/` is the home page and reads
**Home page** when it has no title; otherwise the first eligible route in
manifest order is the home page. Data routes and routes that only accept
input offer Copy URL. Route URLs come from one server projection with the
page (`routeLinks`) that follows the page-link selection `canDescribeCodePages`
from `@k2b/cloud/contracts`; the browser does not build them. A route whose URL
cannot be built is listed without Copy URL. Core's server-only `describeCodePages(codeId,
{ id: versionId, manifest })` in `apps/cloud/services/core/src/code/page-links.ts`
is the single selection for the Code page and version handoffs. It returns
`{ versionId, homeUrl, pages: [{ entrypoint, title, path, isRoot, href }] }`;
`homeUrl` is null when no route qualifies. Each `href` is the checked route
path appended under `/code/<id>`, so a page at `/code/import` opens at
`/code/<id>/code/import`; a page whose URL cannot be built is left out. Only the first matching GET entry
for an address can qualify: an earlier ALL or parameter route can hide a later
page. `title` is the declared title or null; each caller localizes a missing
root title using its request locale, and otherwise displays the path. Authorize the Code and
version read before calling it: the function projects a checked manifest and
grants no access. `core.code.version.read` includes this projection as `pages`
when reading manifest content (null otherwise). The Code page uses that result
for its head and overview, without repeating eligibility or home selection in
the browser. Handoffs may project a submitted version, but only offer Open after
that version is active and the Code is enabled. Waiting versions do not expose
Open yet. On the Code page, a manual automation pause keeps page links available;
policy pauses and revoked versions explain why Open is unavailable.

**Run now** stays available in **When it runs** and shares its pending state
with the head. A pending menu start disables only its own entry, which says
**Starting …**; other entries keep their actions and independent receipts. Only editors may start schedule and manual automations;
event handlers and routes are excluded. Starting keeps the current page and
shows **Run is starting.** with **View run**. The situation replaces **Last**
with **Starting** or **Running now**, including elapsed time from the browser
clock. View run opens that run in the Runs tab. The toast stays neutral when
another run is active: a browser snapshot cannot confirm that this start waits.
Payload-free live hints keep known runs current. Unknown run IDs join one
authorized metadata-list snapshot, at most once per visible ID and at most
once per 30-second window; inputs, outputs and calls are never requested.
A failed or incomplete assignment offers a page refresh. Newer live states
received during the snapshot are preserved.

A failed start offers **Try again** with the original idempotency key, so an
uncertain response cannot create a duplicate run. A pause rejection refreshes
the canonical Code state and names the person who paused it when the current
pause audit entry and directory visibility allow that name. A version approval
rejection links to Versions and keeps **Run now** available.
When a run started on this page fails, a persistent **The run failed: …** toast reports its reason
and links to the run. The head changes in place; the full attention notice
appears on the next load.

## Refused calls

The page reports a refused call like cron reports a failed job: what the Code
tried, as a fact, never as the run's cause. The Code may have caught the
refusal and failed for another reason, so the notice appears only on a failed
run, and a successful run never shows one. The source is what the bridge
recorded at the run (see [Code runs](/en/docs/platform/code-runs)): the first
target refusal (`firstRefusedCallOrdinal`, `firstRefusedCall`) and each call's
`refusalKind`. The page never guesses from a status or an error code.

| Recorded kind | Editors see | Readers see |
| --- | --- | --- |
| `target_refused` (403 or 404) | "No access to Space k7qm2x9a." with the action title, and "Either the service account “Code of …” lacks the right for it, or the target does not exist." Then **Copy handle** and the hint for whoever manages the target, ending "The next run tries again." | "A call was refused." and that everyone who may edit the Code sees which target refused. |
| `chat_of_shared_agent` | "The Code may not write into the chat of a shared agent." with the action title, and the rule: "Code writes only into chats of agents that belong to you alone. This chat belongs to a shared agent. Change the Code so that it writes into a chat of one of your own agents." No handle and no hint for whoever manages the target, because no right changes this. | Nothing. |
| `policy` | "The policy does not allow this." with action and target. No handle, no hint for the target. | Nothing: readers get no calls. |
| `approval` | "This version needs the Cloud admin's approval." with action and target; Cloud admins also get **View approval**. No handle. | Nothing. |

Until a later run of the same automation succeeds, the head of the page names
the rule for chats of shared agents as well, with a link to the failed runs. It
comes from the reason `chat_of_shared_agent` of
[Code attention](/en/docs/platform/code-data-model#read-through-core-queries).

A target appears by type and ID. Its ID is a link only when the type's
`pages` pattern needs nothing but `:id`, such as `/app/spaces/:id`; a pattern
that also needs another value, such as `/app/spaces/:space?item=:id`, or a
type without pages leaves the ID as text. The target's app shows its name on
its own page, to whoever may read it. Action title, type name and icon come
from the manifest in the registry, without a call. Editors' page load reads
the refused call once from Core; readers' page data never contains it,
because a target ID can come from data at run time.

Whoever manages the target adds the service account with the handle in the
target's access editor. There is no access request: the Code's author asks
the target's manager in their own way and passes the handle.

## Mount it

Mount the page at `<resource's open link>/code`. The chat's version card and its
**Copy link** build the address this way from the link your reader returns.
Check that the person may read the resource, then load the page on the server
and render it in an island:

```tsx
import { Layout, loadCodePage } from "@k2b/cloud/ssr";

const ref = { type: "inventory.store", id: store.id };
const code = await loadCodePage(c, {
  owner: { ref, title: store.name },
  href: `/app/inventory/${store.id}/code`,
  // The owner app decides who administers the resource; Core checks it again on every change.
  canManageOwner: permission === "admin",
});
return () => (
  <Layout c={c} context={{ scope: ref }}>
    <StoreCode code={code} />
  </Layout>
);
```

```tsx
// StoreCode.island.tsx
import CodePage, { type CodePageData } from "@k2b/cloud/ssr/code-page";

export default function StoreCode(props: { code: CodePageData }) {
  return <CodePage data={props.code} />;
}
```

Import the page from its own entry, `@k2b/cloud/ssr/code-page`, so other
islands do not load its schemas. `loadCodePage` reads the tab and selection from the URL (`?tab=runs&run=<id>`,
`?tab=secrets&secret=<name>`, `?tab=versions&version=<id>`), so reload, back and shared links keep the view.

## Show Code as a project on UI v2

A page on UI v2 renders the same data with `CodeProject` from
`@k2b/cloud/ssr/code-project`. It shows the Code like a small repository: a
tinted head with the name and the place it belongs to, its facts and the tabs
**Overview**, **Runs**, **Routes**, **Files** and **Rights**. The facts name
whether the automations run, the active version and one that waits, whose
rights the Code runs with, and **Failures, 7 days** with a link to the newest
failed run. The count comes from `core.code.run.failures` (failed and
cancelled runs of seven rolling days); the page adds runs that fail while it
is open and leaves the fact out when Core cannot answer. The phone keeps the
automations and the failures. **Routes** always shows its number, also 0; when
the manifest cannot be read, it shows an error with **Try again** and no
number. The tab groups the running version's routes into **Pages and
downloads**, **Forms and API** and **Webhooks**, reading only the checked
manifest, the same for every viewer: a checked page is a page, a GET or ALL
route the checker proved answers with `c.file(…)`, and on its other paths only
with `c.json` or `c.text` and a literal error status such as 404 (`download` in
the route manifest), is a download, whatever its path is named; versions checked
before Cloud recorded this list such a route as data. `download` is display
metadata like `page`: a hand-built manifest submitted to
`core.code.version.submit` can set it, and it then changes only how the page
lists the route, never what the route may do. A download with a named segment
(`/rechnung/:id`) gets no link, like a page. A public route that is not
GET (ALL included) is a webhook, other GET or ALL routes are pages unless the
checker proved they return data, and the rest take input. Public routes are marked. Each route shows its calls and failures
of the last seven days from Core's `core.code.run.routes`, read once when the
tab opens. When Core cannot count, or its result is `truncated`, the tab says
so and the routes without a count show no number, never zero. Pages open
through Core's page links; download links, **Copy URL** on public routes and
the routes' base come from one server projection that follows the same
page-link selection, `canDescribeCodePages` from `@k2b/cloud/contracts`; the
browser does not build them, and a route whose URL cannot be built is listed
without one. **Overview** shows the description, the pages the Code opens and
its downloads with a link (**Open** or **Download**, from the same projection), each
automation with its last and next run, the last runs, and on the side whom the
Code runs as, its quota (today's AI reference cost against the Code's daily
allowance, and its database) and, for editors, the pull command. **Files** shows how
many files the active version has. Its version switcher lists each version,
newest first: a dot for its state (green while it runs, amber while it waits,
grey before), when it ran ("on since 10/28", "10/21 to 10/28") or its state
word, and below who switched on the running one; for another, its author's
one-line summary, or who made it when it has none. Choosing one shows that
version's files, read only. Cloud has no source editor in the browser: people
change Code with Gustav in a chat, or locally with
[`cld code pull` and `cld code submit`](/en/docs/platform/code-cli). Beside the
switcher, an earlier version compares with the version that is on. The switcher ends with **All versions**, the
history of every version. Before the file's name the bar names the folder
`cld code pull` writes the Code into by default, such as `me/c_8f2k1m`. When
that folder already holds another Code, as when two resource types share an
ID, `pull` uses `<app>/@<code id>` instead. On a wide screen **As ZIP**
downloads the shown version's files, read in the same bounded chunks; leaving
**Files** stops the download. Files and Rights appear only for
people who may change the Code. Put it in
a `Canvas` that fills its pane; on **Runs** and **Files** the head stays and the
list, the chosen run, the tree and the file scroll in themselves.

The host's `footer` appears inside the overview or empty-state content, after
the shared page's information. Use it for an owner-specific recovery action,
such as retrying a prepared-source installation. A v2 `Notice` there uses
`inset` so it stays within the content column below the head.

```tsx
import type { CodePageData } from "@k2b/cloud/ssr/code-page";
import CodeProject from "@k2b/cloud/ssr/code-project";
import { Canvas, Pane } from "@k2b/ui/v2";
import type { JSX } from "solid-js";

export default function StoreCodeV2(props: { code: CodePageData; history: JSX.Element; count: number }) {
  const href = `${props.code.href}?tab=history`;
  return (
    <Pane label={props.code.owner.title}>
      <Canvas label={props.code.owner.title} height="fill">
        <CodeProject
          data={props.code}
          tabs={[{ id: "history", label: "Earlier rules", count: props.count, href, content: props.history }]}
          menu={{ title: props.code.owner.title, items: [{ label: "Process existing items …", icon: "player-play", href: "?catchUp=1" }] }}
        />
      </Canvas>
    </Pane>
  );
}
```

`tabs` adds the application's own tabs, any number, after the five platform
tabs in the order given. Each has an `id`, a `label`, an optional `count`, its
`href` and its `content`. The `id` is a short slug (lower-case letters, digits
and `-`, at most 32 characters) that names no platform tab, and the `href` is a
path on the same Cloud that starts with one `/`. `CodeProject` throws for a
platform id, an id listed twice or any other `href`. A tab is open when the
address's `?tab=` equals its `id`, and `loadCodePage` reports that value as
`hostTab`. An application that keeps older addresses for its tab working may
set `hostTab` on the data it passes itself; Mail does this for `?history=1`
and `?catchUp=1`. `menu` adds the application's own entries to **…** under its
heading, after **Pause automations**, **Run an automation now …**, **Copy
pull command** and **Copy link**. `context` replaces the line under the name,
which otherwise names the owner's type and name, for example with
`"Mailbox Contact · contact@print.example"`. When there is no Code to show (none
yet, no access, Core cannot answer), the application's tabs stay: the head
shows the name, the context line and the `menu` entries only, the bar shows
**Overview** with the Code's notice and the application's tabs, and an open
application tab keeps its content and its place.

**Rights** shows, in this order: a version that waits for a decision, flat in
its section, with a sentence, what it changes against the running one and, in
one row, **Switch on version n** and **See changes** (a version that waits for
an administrator says so instead of offering the switch; the signs `+`, `−` and
`=` are read out as words, and rows Core left out are named, not counted as unchanged); whose rights the Code
runs with (the service account and its handle, or the person and the Code ID); what the active
version may do, grouped into **Read** and **Change**; who sees and edits the
Code, who opens its pages and its public routes; and the secrets. The head
leads to it: **Review approval**, the page's primary on every tab while a version
waits (on Rights only when Rights offers no switch of its own, and beside all
versions only while the chosen waiting version shows no switch there), and the note of
a version that waits for an administrator open **Rights**, and its tab carries
a dot while a version waits (amber) or a run was refused at a target (red). That refusal also shows as a
note in the head on every tab, naming the target and the failed run when the
page loaded them, with a link to **Rights**. There the refused right says
**Access missing** and offers one way on: **Give access** when the application
handles that target's access, else **Who manages it** to the target's page,
else **Copy handle** for a resource's Code, else **See run**. Secrets stand as
flat rows with **Replace** and **Add secret** under them. Adding a secret,
entering or replacing a value, changing its URL and deleting it open v2
dialogs, and what just happened to a secret (replaced, refused, not yet in a
version) stands as a notice above the rows. They write as the v1 Secrets tab
does: the URL is checked before the value is sent, the value never stays in the
page, and a new URL submits a version.

An application offers **Give access** for its own resources with `access`:

```tsx
import { openAccessDialog } from "@k2b/cloud/access/v2";
import type { CodeProjectAccess } from "@k2b/cloud/ssr/code-project";

const access: CodeProjectAccess = {
  types: ["store.shelf"],
  open: ({ target, kind, account }) =>
    openAccessDialog({
      resourceName: "Shelf",
      target,
      pendingEntries: [{ ...account, permission: kind === "query" ? "read" : "write" }],
      loadEntries: (signal) => loadShelfAccess(target.id, signal),
      grantAccess: grantShelfAccess,
      updateAccess: updateShelfAccess,
      revokeAccess: revokeShelfAccess,
    }),
};
```

Pass it as `<CodeProject access={access} … />`. `open` receives the refused
`target`, the refused `operation`, its `kind` and the Code `account` (principal
and display) and chooses the level the operation needs. `kind` is `query` or
`action` as the application declared the operation, so a level by kind needs no
list of the application's own; an operation whose service checks another level
stays a named exception there. `kind` is `null` when Core could not name the
operation, for example while its application is unavailable. The dialog shows
the account as an unsaved change; only **Save** grants it, and the page loads again after a save.
On the rights tab `loadCodePage` reads that account with
[`readCodeOwnerAccount`](../identity/code-service-account-handles.md) at most
once, only for a person who manages the owner and only after a target refusal;
without it, for a disabled account or for a type the application does not
list, the right offers the next way on.

Load the data for `CodeProject` with `ui: "v2"` in the options of
`loadCodePage`. **Runs** then shows a chart of the last 30 days on top, the
runs by day on the left and the chosen run on the right. The list loads in pages
of 50, Core's largest page, and loads the next page as its end comes near; only
the rows in view are in the page, so a long history stays fast. Each run is one
row with its time, automation, trigger and duration, and a failed run names
its reason below. Core's sentence about a run is read only for the chosen run,
so the page costs the same for any number of runs. **All** and **Failures**
show their numbers once every run is loaded, and **+ Filter** narrows the list
to one automation. A run that is still running says so in its duration's
place. On a phone the list stands alone and a chosen run is its own screen.
Its only way back is the host pane's: a host that shows `CodeProject` in a
`Pane` passes `codeProjectPane(data, back, locale)` from
`@k2b/cloud/ssr/code-project` as the pane's `back` and `detail`. It returns
the host's own `back` everywhere else, for a chosen run on the runs tab
"‹ Runs" to the runs with their filters, and for a version named in the
address (`?tab=versions&version=<id>`) "‹ All versions", each as a detail page.

```tsx
const pane = () => codeProjectPane(data, { label: mailbox.name, href: `/app/mail/${mailbox.id}` }, locale());
<Pane label={title} back={pane().back} detail={pane().detail} ownHead>
  <CodeProject data={data} />
</Pane>
```

`empty` fills the page before the resource has Code. Its `text` says in one or
two sentences what Code brings this kind of resource; its optional
`suggestions` are requests in the application's words. The page adds the title
("No Code for Inventory yet."), the button that opens the editing panel and,
for people who may manage the owner, the suggestions and the `cld code init`
command that creates the Code with an example. When the application declares
[`code.ownerLookup`](code-lifecycle.md#resolve-a-short-owner-reference), set
`empty.ownerReference` to the complete `<app>/<reference>`, such as
`inventory/main-store`. The page shows `cld code init inventory/main-store`;
names with spaces or shell characters are quoted. Without a reference it
shows the explicit title, owner type and owner ID flags. The copy button
copies exactly the displayed command; line breaks occur only at spaces.
A click on a suggestion copies it and opens the panel; the panel
cannot yet receive the request itself. Without `empty` the page shows the
title, the button and the command.

```tsx
<CodeProject
  data={props.code}
  empty={{
    text: "Code gives an inventory its own pages and automations.",
    suggestions: ["Warn me when stock runs low"],
    ownerReference: "inventory/main-store",
  }}
/>
```

When a person may not see a resource's Code, the page shows its head with the
name, the place and the number of pages, the line "Only people who may edit
the Code see it." with who can give them Edit, and the pages they can open with
path and **Open**. `loadCodePage` reads these pages with `loadCodeOwnerPages`,
the same links and the same 800 ms budget as the navigation, and nothing else of
the Code. A host that already asked for these links for its navigation passes
that answer as `ownerPages`, so the request asks Core once. Core lists to the owner's members the titles and paths of the pages
they may open; without pages, or without an answer within the budget, the list
and the number stay out. Core does not tell this person whether the automations run,
so the page does not say it. An application that keeps its own tabs shows the
same lines in the overview.

The addresses are `?tab=runs&run=<id>`, `?filter=failed`, `?automation=<entrypoint>` (with `ui: "v2"`), `?tab=routes`,
`?tab=code&file=<path>&compare=<id>`, `?tab=code&version=<id>&file=<path>` and `?tab=rights`. The older addresses still work.
`?tab=versions` marks **Files** and shows the version timeline under the file
switcher. The timeline and the selected version scroll independently. The
timeline loads older versions as you scroll. If loading fails, try again at
the end of the list without losing the versions already shown. Add
`&version=<id>` to choose a version. By default the page selects a waiting
version first, then the active version, then the newest. On a phone the chosen
version opens on its own screen. To decide on a waiting version, use the
same approval controls as on **Rights**, just below the heading. `?tab=secrets` (also with `&secret=<name>`) opens **Rights**
with the secrets. The v1 `CodePage` keeps its Versions and Secrets tabs and
opens `?tab=routes` as the overview and `?tab=rights` as the secrets. The view
keeps the deeds of `CodePage`: switching on a waiting version, running an
automation now, pausing and resuming.

## Say where the page lives

Declare the mount so links to Code lead to it, for example from the history of
what the Code changed in another application:

```ts
code: { owners: ["store"], pages: { store: "/app/inventory/{id}/code" } },
```

Without it, those links open the resource itself.

## Show the entry in your navigation

Offer the page as a "Code" entry under the resource. During SSR, call
`loadCodeAttention(c, ref)` from `@k2b/cloud/ssr`: one `core.code.attention`
query, which Core answers from a short cache. It resolves to
`{ visible, attention }`, or `null` when Core does not answer within its
timeout; it never throws. Start it before your own loads and do not wait for
it much longer than for them, so a slow Core only leaves the dot out.

- Show the entry to the resource's administrators, and to anyone for whom
  `visible` is true.
- Put `CodeNavStatus` from `@k2b/cloud/ssr/code-nav-status` in the entry's
  `meta` with `attention`. It renders `AppWorkspace.SidebarItemStatus`
  `attention`: a warning dot, never a number, when Core reports that the Code
  needs attention, such as a failed latest run or a version waiting for
  approval.

- Use the feat/code sign as the entry's icon, in the text colour of the row.

```tsx
import { FeatCodeMark } from "@k2b/cloud/code/ui";
import { CodeNavStatus } from "@k2b/cloud/ssr/code-nav-status";

<AppWorkspace.SidebarItem href={`/app/inventory/${store.id}/code`} meta={<CodeNavStatus attention={attention?.attention ?? false} />}>
  <AppWorkspace.SidebarItemIcon>
    <FeatCodeMark variant="glyph" tone="current" decorative />
  </AppWorkspace.SidebarItemIcon>
  <AppWorkspace.SidebarItemLabel>Code</AppWorkspace.SidebarItemLabel>
</AppWorkspace.SidebarItem>;
```

The Code page itself always shows the real state.

The same page shows one personal Code: pass `owner: { codeId }` instead of a
resource. Core reads that Code by ID; a Code the person may not see, or Code
of a resource or app, shows the "no access" state. Personal Code runs as its
person, so the page leads with the Code's title, says "runs as you" (or names
the owner when the Code is shared with the viewer) and lists no targets,
because the Code never gets access of its own. A refused call there says that
the person it runs as lacks the right, or that the target does not exist. Gustav uses this at
`/app/assistant/code/<codeId>`.

A panel that declares `code: true` (see [Offer a panel](/en/docs/platform/panels))
appears as **Edit with <panel>** on the page and on an empty page, with the icon
the panel declares; the empty page also says that the panel writes the Code with
the person. The page names no application.

The account handle has one source in the shared page data:
`state.code.serviceAccountHandle`. The loader retains Core’s
`Code.serviceAccountHandle` for both the account line and refusal notices.
Administration reads the same handle for app Code. An unavailable handle hides
the copy action; personal Code has no service-account handle.

## List a resource's Code pages

Use `loadCodeOwnerPages(c, ref)` from `@k2b/cloud/ssr` for a resource's
**Pages** navigation group. It calls `core.code.owner.pages` once with
`{ owner: { type, id } }`. The qualified type names the owning application;
the host needs no Code ID or knowledge of another application's data.

```ts
import { loadCodeOwnerPages } from "@k2b/cloud/ssr";

const pages = await loadCodeOwnerPages(c, {
  type: "inventory.store",
  id: store.id,
});
// Reuse pages.pages wherever this request renders navigation.
```

The result is `{ pages, hasMore }`. Each page has `title` (nullable), `path`,
`href`, `entrypoint` and `isRoot`, using the [shared selection](#open-pages-and-start-runs):
home first, followed by eligible member pages in manifest order. Localize a
missing root title as **Home page**, and otherwise display the path. At most
50 pages are returned, sharing Code's existing list-page limit
(`CODE_LIST_MAX_ITEMS`). When `hasMore` is true, show the pages you received
and say that there are more. Offer the owner's Code page for the remaining
entries only to people who can read the Code, such as those who manage the
owner; a member without Code rights cannot read that page. Do not loop
through reads during SSR.

Core checks the current owner through its canonical reader. Every member who
may read the owner receives the links, with or without Code rights: the people
of a base see the pages of its Code, which they may open as members of this
Cloud. The links carry the title and path only; the Code, other routes,
automations and runs stay hidden. Guests and callers who may not read the
owner receive no links, also with an explicit Code share.
Missing Code, a deleted or unreadable owner, an inactive or policy-paused Code,
a revoked version or an invalid manifest returns an empty list. A manual
automation pause keeps pages available. Discovery never runs page handlers:
their own access rules and checks on data read still apply when opening a
page. A navigation link grants no access.

Call this helper at most once per host request and reuse its answer. The
number of pages adds no permission queries; Core reads one Code row with its
manifest and asks the owner app once. API and CLI consumers call the
same capability and service, for example:

```sh
cld --profile example capabilities query core code.owner.pages \
  --input '{"owner":{"type":"inventory.store","id":"store-1"}}'
```

The helper shares `loadCodeAttention`'s 800 ms budget and respects request
cancellation. It throws if that budget expires or Core or the owner provider
cannot answer; show a load failure with a way to reload instead of presenting
it as an empty group.

## Show the feat/code brand

feat/code is the name of Code in Cloud. Its sign is the slash of the name: a
small commit graph with an origin commit (ring) and a new commit (dot). Show it
wherever people meet Code, with `FeatCodeMark` from `@k2b/cloud/code/ui`:

| Place | Use |
| --- | --- |
| Head of a Code area | `<FeatCodeMark size={30} />` |
| Navigation entry, tab, menu | `<FeatCodeMark variant="glyph" tone="current" decorative />` next to the label "Code" |
| What Code did to an object | `moved by <FeatCodeMark /> “File invoices”` in the row's text size, only when the origin is known to be Code; other work keeps its own name |
| Favicon or app icon | `@k2b/cloud/code/feat-code.svg` |

- `variant` is `wordmark` (default) or `glyph`, the square sign for icon slots.
- `size` is the font size of the wordmark or the edge of the glyph in pixels.
  At 16 px and below, and without `size`, the mark uses a drawing for small
  sizes: ring and dot of the same size and a shorter stroke, so it does not
  read as a needle.
- `tone="brand"` (default) colours only the new commit green, never a
  surface. `tone="current"` draws the whole sign in the text colour, as the
  icons of tabs and menus.
- The mark is an image named "feat/code" for screen readers. Pass
  `decorative` when visible text next to it already names Code.

The mark never wraps and keeps its size in every state. The name stays
"feat/code" in every language.

## Zugriff prüfen

Every signed-in person can reach a private Code route. Check `c.user` in each
protected handler. To share a rule, register `app.use("/private", …)` before
the protected routes. Return 403 to deny or `return next()` to continue.
Matching middleware runs on public routes too, with `c.user === null`.
Resource page templates deny
access until you fill their allowed group IDs. Public routes always receive
`c.user === null`. See [explicit UID, handle, group and Grids checks](code-sdk.md#check-access).

## Webhooks (R1: ohne Secret)

An R1 webhook is a public POST route. It receives no incoming request headers,
cookies or visitor identity and needs no CSRF token. R1 does not verify
signatures; signed webhooks follow later. **ID nehmen → beim Dienst nachlesen → handeln**:
take only the ID from the body, read the real state through `http.fetch` with
an opaque secret marker and declared origin, then act. Never put a secret in
the source or use a URL token as protection. Check access inside each private
handler, or share its rule through `app.use("/private", …)` before the protected
routes. Avoid hand-written `c.req.path` exceptions in global access middleware.
See the [complete example and secret binding](code-sdk.md#webhooks-without-signature-verification).

## Database storage and export

The Code page shows its database size and limit together with the owner's
reserved capacity. Editors and Cloud administrators get an **Export SQLite
database** control for an existing database. The download uses the same
permission-aware service as `cld code db export`; ordinary readers cannot
export. See [Code storage](/en/docs/operations/code-storage) for limits and
database lifecycle.

`CodeDatabaseStatus`, exported from `@k2b/cloud/ssr/code-page`, renders this
status for Code and administrator details. Pass `codeId`, the authorized
`database` usage object.
It inherits the UI locale. `canExport` controls presentation only; the export
service checks permission again.

When an inactive Code's latest and selected versions no longer declare
`database`, its owner and editors see “This database will be deleted on …”.
The default grace period is 30 days. **Export SQLite database** saves a copy;
**Delete now** asks for confirmation and is available to editors and Cloud
administrators. A refused or uncertain request leaves a reload action to check
the current state. Reactivation or a database declaration ends the deadline.

The deletion date stays visible for at least the seven-day reminder period.
Shortening or re-enabling retention recalculates it with that same advance
notice; the Code page and administrator list show the same stored date.

The authorized `database.unused` snapshot contains `since`, nullable `deleteAt`
(null when automatic deletion is disabled), `namespace` and `canDelete`.
`CodeDatabaseStatus` shows this notice and `CodeDatabaseDelete` supplies the
confirmed control on administrator lists. Both inherit the UI locale.
`POST /api/code/authoring/database/delete` takes `{ codeId, namespace, since }`
and binds confirmation to that exact database incarnation and unused period.
The service rechecks editor or administrator permission and refuses a changed
or in-use database with `409`. Repeating an accepted request is idempotent.

## Follow run updates

For the selected run's steps and output, use
[`followCodeRun`](/en/docs/platform/code-runs#read-one-run-and-its-entries).
The shared page uses that binding independently of the display-only `RunLog`.

An island can follow run hints from Core even when its page belongs to another
application:

```ts
import { followCodeRuns } from "@k2b/cloud/ssr/code-live";

const stop = followCodeRuns(codeId, (event) => {
  // Animate the run or invalidate its authorized snapshot. `entrypoint` and
  // `createdAt` place a run the page did not load.
  animateRun(event.runId, event.state, event.at, event.entrypoint, event.createdAt);
}, async () => {
  await reloadRunSnapshot();
});
// Call stop() when the island is disposed.
```

The optional third callback reloads canonical state once after admission and
on `resync`; it receives no event. Without it, resync uses the guarded page
reload and offers a manual reload when that guard prevents another automatic reload. Revocation
or a terminal live failure also uses this recovery path. Reconnects and replay
belong to the platform client. Repeated hints are possible, so animations must
be idempotent. Effect counts refresh with the run's completion hint
(`succeeded` or `failed`); individual effect calls produce no hint. `runId`
identifies the snapshot to refresh, and `at` identifies when Core produced the hint.

A fourth argument takes the live position the page's snapshot belongs to: read
`aiLive.cursor()` on the server before the page's first read and pass it on, so
a run that finishes in between still arrives. Without a position, the callback
covers that gap once after admission. The shared Code page does both by itself;
a host only passes `onLive` to replace that wiring.
See [Core's live channel contract](/en/docs/automation/live-updates#define-the-updates)
for admission rules and the event schema. The helper validates each hint
before calling `onRun`.
