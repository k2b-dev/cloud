---
title: Layout and navigation
navTitle: Layout and navigation
section: Frontend
order: 820
description: Place application pages in the shared Cloud layout and navigation.
tags: [layout, navigation, breadcrumbs, page trail, back link]
updated: 2026-12-30
---

# Layout and navigation

Wrap a Cloud application page in `Layout`, `AdminLayout`, or `MinimalLayout`.

The shared layout provides the app bar, the phone header, app navigation,
mobile navigation, global search, profile preferences, and, on anonymous
pages, breadcrumbs and a footer.

Layout owns Cloud chrome; an [application shell](/en/docs/frontend/application-shells)
owns the geometry inside it.

Use `focusMode` for a dedicated editor or pop-out window. It hides the app bar
and header while keeping the signed-in profile available to access dialogs and
panels, so they can identify the current person just as on a regular page.

The phone header names the current app. A page that an app hosts for someone
else, such as a Code page, passes `headTitle="page"`. The header then shows the
page's own title, or the Cloud's name when the page has none. On a signed-in v2
page that title follows `layout.update()`. A signed-in v2 page with a level above it names that level instead, as its way up (see
[Show the way up](#show-the-way-up)).

Application authors put objects in the sidebar and views of the open object
in `AppWorkspace.Head` as `ViewTabs` links with `?view=`. Filter chips and
quiet secondary actions share that row while the workspace width permits;
filters wrap and the quiet filtered result count disappears first. Put the
one filled primary action in `Head.primary`; on phones it is the round button
at the end of the head. See [Objects on the left, views in the head](/en/ui/layout/workspace#objects-on-the-left-views-in-the-head)
for the complete rule and API.

## Know the shell at each width

The shell has three forms. They are CSS on the same server-rendered markup, so
a page arrives in its final form and nothing moves when its islands mount or
when people navigate.

| Width | Signed-in pages | Anonymous pages |
| --- | --- | --- |
| Below 1024 px (phones, iPads upright) | App gradient with a title row, search, the Assistant panel control when available, and the app menu; a soft content card down to the screen's bottom edge | Flat header with Home, the app name, search, the app grid on app pages, theme and language, and sign-in |
| From 1024 px | No header. The 56 px app bar sits on the app background. The app area is a card whose spacing grows from 4 px at 1024 px to 8 px at 1440 px and whose radius grows from 10 px to 14 px. Wider windows keep those dimensions | Header with breadcrumbs, theme and language, and sign-in; cards on the app background |
| From 1680 px | As from 1024 px, but the app bar shows each entry's name beside its icon and is 208 px wide, unless the person turned names off | As from 1024 px |

Where the app area is a card, the outermost workspace is that card. It has
rounded corners and the card's frame, also when it is `flat`. Render that
workspace as the page's own content, not inside a wrapper element, so it fills
the app area and its frame shows in the card spacing. A page without a
workspace shows its content on the app background, so scroll the content in a
`ScrollArea` and do not wrap it in an opaque surface that fills the app area.
When the sidebar is hidden, also together with the app bar, the work area
takes its column and rounds its start corners with the card, so nothing in the
workspace paints past the card's corners.

From 1024 px the app bar holds Home, the apps, the app grid, the panel button
when a panel is offered, search, and the profile avatar. Its
controls are 44 px targets. Each app's icon carries its app's color, held at
3:1 on the app background (see
[Set the application appearance](/en/docs/build/define-app#set-the-application-appearance));
names, counts, and the bar's own controls stay neutral. From 1024 px the open
app has the tinted fill of a selected sidebar row, without an edge, with its
icon in the app ink. The panel button's arrow and name say whether a click
opens or closes the panel, and an open panel keeps a blue fill.
Announcements and account notices above the app are cards with the card's
spacing.

From 1680 px the app bar shows names: the installation's name beside the logo,
each app, shortcut, and the app grid with its name, search with its shortcut,
the panel, and the person's name beside the avatar. Rows take the measures of a
sidebar row: 32 px high, 15 px icons, and 13 px names in the regular weight,
the open app's name semibold. They stay on the app background without a
surface, edge, or shadow; icons keep their column, so turning names on moves
no icon. A name too long for the row ends in an ellipsis, and the entry's hint
shows it in full. Entries show their hint only while their name is hidden or
cut off. A count stands at the end of its row as the sidebar's quiet number
on a light ground. The width follows the window alone; the person's setting only allows it
(see [Personalize the app bar](#personalize-the-app-bar)). The server renders
the setting, so the first frame already has the final width. Hiding the
sidebar hides the wide app bar as it hides the narrow one.

The installed app reports safe areas, such as the status bar and the home
indicator. From 1024 px the card and app bar stay below the status bar. The card keeps its spacing at the
bottom, and its surfaces keep their content
above the home indicator.

Below 1024 px, including an iPad upright and in Split View, the signed-in canvas
shows the app gradient. Its title row has no line or surface fill and holds
the app's name, search, and the app menu in that order. There is no
bottom bar. The Panel button opens an available provider; the app menu's first tile is **Home** (**Start**
in German), followed by the person's app bar shortcuts and then every other
app.

The phone's content is a soft card with 28 px top corners that reaches the
screen's bottom edge. A regular signed-in page scrolls inside that card
(`main`), while the window stays still. Content wider than the card scrolls
sideways inside it, as from 1024 px. The card's content ends above the bottom
safe area; the title row and canvas keep the top and side safe areas. The
app's primary action stays the round button at the end of the workspace head.
Anonymous phones retain Home in the header, its bottom line, a flat surface,
and document scrolling. The device app's own flat bottom bar is unchanged.

Applications need no changes for any of this; see
[Application shells](/en/docs/frontend/application-shells#supply-mobile-navigation).
Signed-in pages show the way up to the pages above them instead of a
breadcrumb header; see [Show the way up](#show-the-way-up).
A regular page, without `fullWidth` or `fullPage`, owns its inset: from 1024 px
no header sits above a signed-in page, so give the content its own padding, as
`AppOverview` does.

From 1024 px, `AppWorkspace.Detail` is a column when it fits beside Main's
minimum (320 px, raised with `AppWorkspace.Main minWidth`). Otherwise it waits
behind **Details**; selecting an item opens it directly as a drawer. The
column shares the workspace surface. The drawer sits flush with the app card's
edge; Escape parks it and returns focus to Details. Opening Cloud's panel
parks the drawer; closing the panel restores the column if it fits. The panel
never closes automatically. Below 1024 px, Detail remains a phone sheet or page.
Use `scrollClass="k2b-detail-trail"` on DataTable or mark a board's horizontal
scroller with `k2b-detail-trail` so its last item can scroll beside an open drawer.
See [Detail and panel](/en/ui/layout/workspace#detail-and-panel) for sizing,
focus, gestures, and the close-action contract.

### Hide the app bar and navigation

From 1024 px, **Hide sidebar**, the first entry of the profile menu, or `Cmd+\`
(`Ctrl+\` on other systems) hides the app bar. From 1024 px, it also hides the outermost
workspace's sidebar. The shortcut is listed under keyboard
shortcuts in the command palette. Only the avatar stays: it floats at the bottom
start corner of the app area, and its menu starts with **Show sidebar**. That
entry, the same shortcut, or a drag from the left edge on a touch screen shows
them again. The browser remembers the choice in a cookie, so a
reload shows the same page. Phones ignore it. On keyboard layouts without a
direct backslash key, such as German, use the profile menu.

Applications need no code. Keep actions people need available outside the
sidebar too, through the application's own links.

### Hide the content with the privacy screen

On computers with a mouse or touchpad, the signed-in `Layout` covers the
content when someone looks over the person's shoulder. It hides, it does not
lock. People start it with **Privacy screen** in the profile menu, the
command menu's **Cloud** group, or `Ctrl+.` (`Cmd+.` on macOS), also over an
open dialog. Without input for the person's timer (default two minutes;
30 s, 1, 2 or 5 min, or Off under Profile settings › At your screen, `/me#screen`)
it starts on its own. Ten seconds before, a countdown shows
above the profile in the app bar, or as a pill above the avatar while the app
bar is hidden; any input cancels it. Phones and touch-only tablets have no
privacy screen.

While it is on:

- The whole screen blurs and becomes `inert`: the app bar with its icons,
  counts, search and avatar, the navigation, the content, floating
  windows (normal and maximized), dialogs and toasts. Where the browser has
  the popover API, one tinted, blurring veil lies above every layer, so the
  whole screen hides evenly, also a part that cannot blur alone, such as a
  selected row's fill. Only the hint and the islands below stay sharp; the
  veil is open over the islands and takes no input. Nothing moves:
  positions, scroll, focus, caret and unsaved input stay, because the
  page is never rebuilt. The tab shows only the installation's name.
- A primary click anywhere or a key shows the content again. That click or key
  never reaches the page: the pointer sequence and the key until its release
  are used up. Mouse movement, scrolling, right and middle clicks only light up
  the hint. Modifier keys, Tab and IME composition do not lift it.
- All Cloud tabs of the browser cover and show together and share the idle time.
- Opening or loading a Cloud page counts as input, like a click: that page
  never covers on arrival, every other tab shows its content again, and the
  idle time starts over. A tab opened in the background or a prerendered page
  counts once the person sees it; until then it covers with the other tabs.
  A return with Back from the back-forward cache counts too. A covered page
  that reloads stays covered, because the reload may be automatic, such as
  after an update.
- The shared workstation's sign-out warning always comes first: while it is
  open the privacy screen neither starts nor lifts, and its **Continue
  working** also lifts the privacy screen. Covered content stays blurred while
  the warning counts down. Its main action stays blue, including over an AI page.

Cloud's global search, resource pickers, file-saving dialog, and app menus also
keep the normal blue primary palette when opened over AI work.

Applications need no code for this. Mark only the exceptions with
`data-cloud-privacy`:

| Value | Use it for | Effect |
| --- | --- | --- |
| `live` | A running dictation or call | Stays sharp and usable, and pauses the timer while it exists |
| `keep` | Progress people watch, such as an upload | Stays sharp and usable |
| `blur` | A part inside a `live` or `keep` element that names content, such as file names | Blurs and becomes inert |

```tsx
<section class="upload" data-cloud-privacy="keep">
  <p>42 % · 3 files · about 1 min left</p>
  <ol data-cloud-privacy="blur">{rows}</ol>
</section>
```

Render `live` only while the work runs; when it ends, the idle time starts
again. Keep islands small: everything inside one stays readable. A `blur` part
also leaves the accessibility tree, so put a live region that names content
inside it. An element with text of its own beside an island covers whole,
the island included, because loose text cannot blur alone. Open dialogs and
popovers cover too, also in pop-out pages without the app bar. A container
without a box of its own (`display: contents`), such as the `@k2b/ui` portal
root, cannot blur, and a blurred container would become the frame of the
fixed windows inside it and move them; such containers cover through their
children. Loose text directly in a `display: contents` element has only the
veil over it, so wrap it in an element.

## Render the application layout

```tsx
<Layout
  c={c}
  title={[
    { title: "Inventory", href: "/app/inventory" },
    { title: item.name },
  ]}
>
  <ItemDetail item={item} />
</Layout>
```

The last entry is the page title: it names the browser tab and the page in
the shell. The entries above it are the pages above this one; on signed-in
pages the shell turns them into the way up (see below). Anonymous pages show
the entries as breadcrumbs in their header from 1024 px; the final breadcrumb
has no link. A plain string is valid for a one-level title.

Signed-in pages show the shared panel slot when at least one authorized
application declares a provider. Use `panel={false}` to hide it on sign-in,
print, presentation, or public pages that use `Layout`. Anonymous pages have
no slot. `PanelLayout` renders the provider page itself, without shell chrome.
See [Offer a panel](/en/docs/platform/panels).

Set the place with `context={{ scope: { type: "inventory.warehouse", id: warehouse.id } }}`.
The shell can infer a detail from a declared resource page. For an optional
detail, pass `open` from the actual result, including an empty array when
the detail is closed. Use the public IDs the owning readers accept.
`context={false}` disables sharing for this page.

Publish the same information as the view changes inside a Solid island.
The accessor follows its owner and updates in place, including when a
request is superseded. Read only the committed result.

```ts
import { publishPageContext } from "@k2b/cloud/browser/panel";

publishPageContext(() => {
  const item = currentItem();
  return {
    scope: currentScope(),
    open: item ? [{ type: "inventory.item", id: item.id }] : [],
  };
});
```

Outside Solid, `publishPageContext({ scope: null, open: [] })` returns a
disposer. Calling it reveals the previous source or the server context.
Use this form for a temporary overview. Publishers work
before the lazy panel controller loads and across independent islands. Cloud
asks consent per provider app before sharing; Core providers need no consent.
See [Page context](/en/docs/platform/panels#page-context) for reading it and
its authorization boundaries.

`printHint?: string` supplies the application's final localized export or printing guidance. In regular and focus mode, `Layout` appends a screen-hidden `data-print-fallback` as the last child of the app canvas. When no `data-print-region` exists, only this fallback prints. Its default hint is “Open the item you want to print, or use the app's export.” Pass an app-specific sentence, such as “Open a note to print it, or download it as a PDF from the note's details.” See [Browser printing](/en/ui/layout/print) for marking printable content.

`ui?: "v2"` (provisional, like `@k2b/ui/v2`) renders the page's content as a
v2 scope: the content area carries `.k2-ui`, the v2 app colour `--k2-app` is
the app's accent, and `--k2-app-ink` is its nearest tone that keeps 4.5:1 on
the v2 surface and tint in each theme. The shell around it stays v1. Use it only on
a page whose content is built with `@k2b/ui/v2`.

`surface={false}` leaves out the content card: the page's content stands on the
page background itself, on a signed-in phone too, where the card under the
title row goes. Use it for a page of tiles that are cards of their own, such as
the start page, together with `Workspace plain`; a page with lists, tables or a
reader keeps its card.

On a signed-in phone, an open v2 detail's way back (`Pane back`, the part
`Back`) takes the title's place in the phone bar, such as “‹ Posteingang”, with
search, the Assistant panel control when available, and the app menu beside it. The content starts at the top, and the
keyboard reaches the way back right after the bar's controls. The app changes
nothing for this. A banner between the bar and the content keeps the bar whole,
and the way back keeps its own row below. Like a v1 workspace, a v2 workspace
brings its own head, so the shell's row of the way up stays hidden above it.

On a signed-in phone the search of a v2 page's head sits in the phone bar, as
in the approved Mail mockup: the bar's search button, named “Search”, opens the
head's search field (`HeadSearch`), which opens over the head and brings the
phone's keyboard; Escape leaves it with its words and returns the focus to the
button, however the field got it. Empty, the field folds away; its words keep
it open over the head. The Tab key reaches the
field only through that button. The head keeps its room for its views. The global
search then leads the app menu (the ⠿ sheet) as its first entry, “Search
everywhere”. Without such a field, or while an open detail hides the head, the
button opens the global search. If the mounted workspace supplies a
[search action](/en/docs/frontend/application-shells) it opens with the
application selected. The app menu has no duplicate entry. Layout marks the v2 content with
`data-k2-host-search`, and `@k2b/ui/v2` folds the head's search away there.

A v2 page can also give its own menu to the phone bar. Pass the same
`{ label, items }` as `menu` to `V2WorkspaceNavigation` and mark the head's
`Menu` as `hosted`, at the end of a head `Bar` or among a `RecordHead`'s
`actions`. Below 64rem, where the phone bar shows, the menu appears beside
the shell's search, leaving the head's width for its view tabs. The bar and
the head use the same breakpoint, so at every width and browser font size
exactly one of them shows the menu. While a detail that covers the phone's page
puts its own actions into its way back (`backActions` of `Pane`), the bar's menu
gives way to them, so two "…" never stand side by side. Once the page's island runs, the bar's
button opens the head's own menu (`hostedMenus` of `@k2b/ui/v2`), on a phone
as a sheet. It holds the same entries as in the head: when a long title leaves
no room for the head's buttons, those buttons come first, then a line, then the
page's own entries, with their submenus, ticks, choices, in-place links and
panels such as a date picker. While it is open, the bar's button says so
(`aria-expanded`) and names that menu. As the menu closes, the focus goes to
the bar's button, also when the press did not focus it, unless an entry moved
the focus on purpose. A head button that folds while it has the focus, or the head's
menu button as it leaves the head with the focus, hands the focus to the bar's
button too. Only a hosted menu of the page's own island opens there; before the
island runs, the bar lists the `menu` entries that came with the page. On wider
screens the menu stays in the head and takes the folded buttons there. Layout
reserves its place in the server render.

Use `fullWidth` for a multi-column workspace. Use `fullPage` for a fill-height
surface without the footer. Full-page and focus-mode surfaces contain viewport
overscroll: their inner content, including embedded editors, owns scrolling
without moving the outer Cloud shell or triggering pull-to-refresh.

The shell measures the visible window with the dynamic viewport (`dvh`), not
`vh`. Signed-in pages, pages from 1024 px, and full-page surfaces at every
width are exactly as tall as the window and scroll their content inside it.
Below 1024 px, a regular anonymous page grows with its content. `vh` follows
the larger viewport of a browser whose toolbar can collapse, such as Safari on
iPad, so a page sized with it would scroll by that difference although its
content fits. A surface that renders
without the shell, such as a pop-out window or an unattended display, takes its
height from `dvh` too, with `h-dvh` or `min-h-dvh`.

The layout reserves a stable scrollbar gutter on every page scroller it owns:
the content area of regular pages from 1024 px and, below 1024 px, the soft card
of signed-in pages and the document of anonymous pages, except full-page and
focus-mode surfaces. Switching between short and long pages or tabs therefore
does not shift the content sideways where scrollbars take layout space.

Every Cloud page, with any layout, preloads the Latin Onest faces at
weights 400, 500, and 600 next to its stylesheets, and Core serves every face
with `font-display: optional`. A face that is ready for the first frame is the
one the page shows. A face that arrives later never replaces the fallback on a
page already shown, so text does not re-wrap and no button changes its width.
WebKit can set text it lays out later in such a face, such as an island's
first render, so the page head checks the first frame before it is painted,
in Chromium and WebKit: if one of the three preloaded faces (Latin
Onest at 400, 500 and 600, normal) is missing, the page takes the Onest
faces out of its stylesheets and stays in the fallback, the faces that made
the frame included. Every font stack then goes on to what follows Onest in it: first a local Arial sized close to Onest,
so an app's own font stays as it is. Other faces are not checked. The next
full page load finds the faces in the browser cache. A page that swaps
its content in place, such as with `@k2b/ssr/nav` or the accounts page swap,
keeps the document, so a face that missed the first frame stays in the fallback
there until the next full load. A page also preloads the bold face (700) when
its first HTML holds bold text (`strong`, `b`, or `th`), and Geist Mono when it
holds code (`code` or `pre`). Use these elements for such text instead
of a class alone. Other faces load when a page first uses them:
IBM Plex Sans Condensed and scripts outside Latin. On a first visit they can
stay in the fallback font until the next full load. The `@k2b/ui` preset itself keeps `font-display: swap` for
applications outside Cloud that do not preload its faces.

The Tabler icon font is divided into about fifty files. After its stylesheet is read, a page loads only the files whose icons it shows. An icon that first appears later, for example in a menu, can bring one more file. The template does not preload any of them. The icon preset reserves a one-em box that stays empty until the icon arrives, so the label beside an icon keeps its position.

An application preloads the font files of the `@k2b/ui` release that its
`@k2b/cloud` version depends on, and Core serves the files of its own release.
When a font update changes the files between those two releases, the preloads
return 404, and a first visit shows the fallback font. Update
`@k2b/cloud` to Core's release to preload the right files again.

Do not reproduce Cloud chrome inside application content.

### Keep a record’s main value visible

Give one short string or number in `RecordHead.facts` the flag `lead: true`.
It uses the app color. All facts stand beside the name when they all fit, and
the head stays in view while the content scrolls. Otherwise all facts stand in a
white row below the head, which scrolls away with the content. On a phone they
always stand in that row.

If the words of a fact change while the page is open, list all of them in
`reserve`, such as `["Saved", "Not saved yet"]`. The fact keeps room for the
longest one.

A fact can also show a value that a person is editing, such as a title or a
total. Nothing below the head moves while the value grows. If the head runs out
of room, the longest text ends in "…" and its tooltip shows all of it. The head
arranges its facts again when the page opens, when its width changes, or when
the record gets another name while no field has the focus.

`headScrolls` of `Pane`, and `condense`, `brief` and `compact` of `RecordHead`
are deprecated and have no effect.

For groups of short attributes, pass `FactGrid` an array of `groups`.
Each group has a `title` and `items` with a `label` and `value`.
Give required attributes a localized `required` marker. For a missing value,
set `missing: true` and supply text that explains what is missing.

## Show the way up

Give every page its title array and nothing else: on signed-in pages the shell
derives the way up from it by one rule, the same for built-in and third-party
apps.

1. The last entry is the page. Above it, Start (`href: "/"`), the app's own
   root (an `href` equal to the app's route prefix, such as `/app/accounts`),
   entries without an `href`, and an entry that links to the page itself are
   dropped. The app bar already leads to Start and the app. Admin is the root
   of its area in the same way: an `AdminLayout` page shows its title alone,
   whether Core or an application owns it.
2. What remains are the levels below the app root. Their number alone decides
   the form:

| Levels | Form |
| --- | --- |
| 1 | The title only. |
| 2 | `‹ Parent` above the title. |
| 3 or more | A path row with every level above, each a link, above the title. When the row does not fit, its middle collapses into `…`, a menu of the hidden levels; the first level and the parent stay. |

The row above the title is 12 px text and the title 14 px, stacked in one
46 px row, so the height never changes between depths and a list beside a
detail keeps the same height. Below 1024 px a back arrow left of the title
replaces the row; its accessible name names the parent, for example "Back to
Users". Depth decides rather than the app, so the same depth looks the same
in every app, and an app cannot pick a form that breaks on a narrow screen.
Anonymous pages, which keep their breadcrumb header, and focus-mode surfaces
such as pop-out editors show the title alone.

The way up appears where the page's title belongs:

- In an `AppWorkspace`, its head above the work area shows it. On a one-level
  page the head stays away from 1024 px, because the app's own heading or its
  sidebar names the page and the app bar marks the app; where the sidebar is
  an overlay, the head also holds the navigation button and then shows the
  title alone. So a one-level page without a heading of its own shows no title from
  1024 px; render a heading or `PageTrail` when the page should name itself.
- A page without a workspace gets a row from the shell above its content, only
  when there is a level above.
- On a signed-in phone, a v2 page (`ui="v2"`) with a level above shows the
  parent in the phone bar in the title's place, such as "‹ Rechnungen" for a
  record below its table. It leads back to that page as this tab left it, and
  its accessible name names the parent ("Back to Rechnungen"). The title and
  the app menu step back; search, the page's menu and the app grid stay. An
  open detail's `Back` takes the place instead. From 1024 px nothing changes.
- An app that draws its own header places `PageTrail` there, from
  `@k2b/cloud/ssr/islands`. It shows the same title and way up from the same
  title array, as a heading, and the head and the shell's row step back while
  it is on the page:

```tsx
import { PageTrail } from "@k2b/cloud/ssr/islands";

<header class="flex min-h-[2.875rem] items-center gap-2 px-2">
  <PageTrail subtitle={formatDuration(entry.minutes)} />
  <TimerButton />
</header>
```

From 1024 px, when a visible, non-collapsed workspace sidebar marks the exact
current page with `aria-current="page"`, or the item a deeper page belongs
to, the workspace shows no title row and no back link: the marked item names
the place and links the way up. `AppWorkspace.SidebarItem active` and
`active="ancestor"` render these marks. The page title stays the document
title, and a visually hidden `h1` on a page that has no `h1` of its own in
Main. A workspace whose sidebar is an overlay and phones keep the back link.
Alt+Up still goes to the parent.

Name the page in its content: Spaces names the space above its views in
the sidebar; a note in Notebooks has its own first heading. The sidebar also
names the page. Mark the exact current page with `active`; on
a page deeper than the sidebar lists, mark the containing item with
`active="ancestor"` so it stays highlighted and stands for the way up.

The links keep the parent's `href` from the title array, so a new tab, a
copied link, and a reload lead to the page itself. A plain click returns to
the page as this tab left it: Cloud remembers each page's last URL and scroll
position per tab, so filters, search, and position survive the way down and
back up, and the row that led down is marked. A page below the parent, such as
a document whose address carries its folder's query, never counts as the
parent. Put a list's filters into the parent's `href` when a page knows them,
as Accounts does for its user list.

**One level up** (`Alt+↑`, `⌥↑` on a Mac) goes to the parent the same way.
It is a context command: the command palette shows
it, with the parent's name, only on a page with a level above. It does nothing
while the focus is in a text field, and a focused widget that uses the keys
itself keeps them, such as a tree item that moves up or an open list.

After an in-page navigation, call `layout.update()` from the island with the
new title array; the way up, the head, and `PageTrail` follow, also a
`PageTrail` rendered on the server. The array follows the same rule as on the
server. Cloud finds a link to the page itself by the address at the end of the
current task, so change the address in the same task, before or after the
call. `title` alone renames the page and keeps the levels above it:

```ts
import { layout } from "@k2b/cloud/ssr/layout-runtime";

layout.update({ breadcrumbs: [{ title: "Files", href: "/app/files" }, ...folders, { title: folder.name }] });
layout.update({ title: note.title });
```

An island that navigates in place, such as a file browser with running
uploads, takes the way up itself: `layout.handleUp()` gets the destination,
the parent as this tab left it, and returns `true` when the island goes there
in place. Otherwise the page loads. The destination is always a path on this
origin. A level whose link leads elsewhere, or to a path that starts with `//`
and would read as another host, stays a plain link.

```ts
const stop = layout.handleUp((href) => {
  if (new URL(href, location.origin).pathname !== "/app/files") return false;
  void openFolder(href);
  return true;
});
onCleanup(stop);
```

Do not add a back button of your own for a page the title array already
leads up to. Keep buttons that do something else, such as leaving an editor.

An app whose content already holds the way up, as the Files listing does with
its parent row, passes only its root and the current page for those pages.
The shell then draws no back link there at any depth. The app registers its
own context command for `Alt+↑` with `registerContextAwareCommand` from
`@k2b/cloud/browser/commands`, because **One level up** is offered only on a
page with a level above.

## Render anonymous application pages

`Layout` uses the same application shell for authenticated and anonymous
requests. Anonymous pages keep the header at every viewport width as the same
floating card, with the same controls at every width: Home, the app grid
on a page that belongs to an application, a language menu, an appearance
button, and **Sign in**. Only the labels shorten: the language reads "English"
from `md` and "EN" below. The language menu reloads the page in the chosen
language. Each click on the appearance button switches to the next mode (light,
dark, automatic); its tooltip and accessible name state the current and the
next mode. **Sign in** returns the person to the page afterwards through
`redirectTo`. The header shows the application name from `md` and the
breadcrumbs from `lg`; on a phone the page's own heading names the page.
Anonymous pages do not render the authenticated application rail, global
search, notifications, or profile actions.

Use this default for public pages that should still look and navigate like a
Cloud application, such as a utility catalog or public reference. The presence of
`Layout` does not authorize the route or its data. Follow
[Public and anonymous access](/en/docs/identity/public-and-anonymous-access)
for route and resource policy.

## Keep an app-owned public surface minimal

Use `MinimalLayout` when a standalone page should keep its application-owned
background, spacing, branding, and content geometry without Cloud header,
rail, or canvas styling:

```tsx
import { MinimalLayout } from "@k2b/cloud/ssr";

return () => (
  <MinimalLayout c={c}>
    <main class="flex flex-1 items-center justify-center p-4">
      <PublicDocument document={document} />
    </main>
  </MinimalLayout>
);
```

`MinimalLayout` installs the request locale, persisted theme, and browser
time zone expected by Cloud and `@k2b/ui`. When the browser's time zone
differs from the one used on the server, the page normally reloads once
to show local times. On a form without local dates, such as sign-in, set
`reloadOnTimezoneChange={false}` to keep the form open. The browser still
records the time zone for the next page.

`MinimalLayout` ends the page with a
footer that holds the legal links of all running applications and the
language and theme settings for visitors. The legal links come from the
runtime registry, so they appear when the router installs
`middleware.runtime()`. The language control shows the current language and
switches between English and German. The theme button shows the current
choice. Each click switches to the next: **Automatic**, **Light**, **Dark**,
then **Automatic** again. Below the `lg` breakpoint both controls are compact:
the language control shows the language code, such as `DE`, and the theme
control only its icon. The full
language name remains its accessible label. The theme button's accessible
name states the current choice and the next one. Where the legal links and
the controls do not fit one row, the controls move to a second row below the
links. On touch screens, every footer control is at least 44 px tall, and no
control covers another.

The page content and the footer share one column that is at least one
viewport tall, and the content comes first. On a short page the footer sits at
the bottom of the screen, and on a long page it follows the content. To fill
the space above the footer, give the content root `flex-1`, not
`min-h-screen`, which would push the footer below the first screen. An app
surface that scrolls inside itself uses `flex: 1 1 0` with `min-height: 0`.

Set `preferences={false}` for embeds or fixed presentation surfaces, such as
an unattended display, that must show neither legal links nor controls. The
layout then adds no wrapper around the content. The older corner values
`top-left`, `top-right`, `bottom-left`, and `bottom-right` are deprecated and
behave like the default.

Set `ui="v2"` (provisional, like `@k2b/ui/v2`) when the page is built with
`@k2b/ui/v2`, such as a venue's public programme, a public form, a share or a
kiosk screen. The layout then puts the content in the `main` landmark as the
v2 scope in the application's colours, as `Layout ui="v2"` does, with no Cloud
chrome. Such a page links Core's `/public/v2.css` in place of `global.css`: v2
and Cloud's v2 additions without v1, Tailwind and the shell (about 17 KB instead
of about 165 KB with Brotli). Its footer keeps the legal links, and the language
and theme choices become v2 menus. The page still loads the fonts, the icons and
the application's own `app.css`, for drawings inside a `Canvas`. The content fills the window above the footer: return one `Workspace`
without a sidebar, with the brand and the one task in its head. With
`preferences={false}`, a kiosk screen takes the whole window and its `Pane`
scrolls inside. The k2b-ui recipe `public-page` shows such a page and its kiosk
state. Beside a Core from before `v2.css` the page keeps that Core's
`global.css` and the v1 footer, and its content stays v2; see
[Upgrade Core before v2 visitor pages](/en/docs/operations/deployment-requirements#upgrade-core-before-v2-visitor-pages).
A page that still holds islands built on `@k2b/ui` v1, such as a hosted Code
page's label and its dialogs, sets `v1Islands`: it links `global.css`, which
carries the same v2 rules, so its frame and footer look the same.

```tsx
<MinimalLayout c={c} ui="v2">
  <VenueProgramme />
</MinimalLayout>
```

By default the content spans the window. Set `measure` to stand it in one
centered card instead: `measure="page"` for a page such as a programme, at
most 1200 px wide, and `measure="task"` for one task such as a feedback form,
at most 560 px wide. From 1024 px the card stands on the page's canvas, 48 px
below the top of the window, and ends with its content; the `Workspace` is the
card, with its thin edge and rounded corners, so no second box surrounds it.
The card's edge closes its content, so the last line in each column gives way.
The window's own background is the canvas too, so pulling past the end of
the page shows no strip of another color.
Below 1024 px the content keeps the full width and the normal text edge, as
without a measure. The measure is a rule of Core's `v2.css` on the server's
markup, so nothing moves while the page loads. Beside a Core from before
`v2.css` the content spans the window.

```tsx
<MinimalLayout c={c} ui="v2" measure="task">
  <FeedbackForm />
</MinimalLayout>
```

### Receive visitors in the Empfang frame

Every page a visitor sees before or outside the Cloud, such as the sign-in, a
consent, a shared file, a place's guest page or a public Code page, stands in
one frame: set `reception`. On top stands the plate of who runs this door,
then one calm column on a wash of the house color, and the quiet footer with
the legal links, the language and the theme. The opaque wash stays fixed
behind the whole page, including its footer, while long content scrolls over
it. Both themes use the privacy screen's gradient, tinted with the primary
color and fading into the surface.
`reception` takes the place of `measure`.

- `width` sets the column: `form` (360 px, the default) for a sign-in or a
  password, `share` (480 px) for a consent or a share, `document` (640 px)
  for a file, a document or a Code page, `wide` (960 px) for a place's guest
  page. On the phone the column keeps 16 px on each side.
- Without `plate`, the plate is the operator's: the installation's logo and
  its name from the `app.name` setting, which every application's settings
  snapshot holds. The application reads nothing for it.
- A place gives its own `plate`: its `mark` (a Tabler icon or a picture,
  shown as a strong 44 px tile in its color, `#rrggbb` or `#rgb`), its
  `name`, one quiet `meta` line, and at most one `action`, the page's one
  primary. The color washes the top and paints the tile and the primary,
  worked out on the server. The operator then stands quietly in the footer.
- By default (`align: "center"`) the column is centered vertically on wider
  screens and starts at the top on phones. On the phone the name is a size
  smaller, and the plate's `action` takes the full width under the name.
- `align: "top"` starts the column at one fixed height instead of centering
  it. Use it where a visitor moves between pages whose task grows or shrinks,
  such as the account types of the sign-in, so the plate never moves.
- `align: "middle"` centers the column and its plate on every width, including
  phones. Use it for a short message, such as a thank-you or a dead link.
- `align: "start"` starts the column right under the frame's top edge (64 px,
  40 px on the phone). Use it for a tall task whose height only the browser
  learns, such as a public Code page: the plate never moves, and the task and
  the footer stay in the first window where they fit.

The column comes with the server's markup and keeps its place in every state
and in both themes, so nothing moves while the page loads. The content inside
the column is the application's: a page title (`h1`), its fields and its
actions, without a frame or a footer of its own.
The plate and task are 40 px apart (28 px on phones). Field labels inside
the reception frame show every line of a visitor's question; the optional
marker stays at the top end of the label.
Labels take their natural line height. `Field.Row` uses the full column width
with 16 px between its fields.
On phones its fields stack 20 px apart, and task buttons are 44 px tall.

```tsx
<MinimalLayout c={c} ui="v2" reception={{ width: "form" }}>
  <SignInForm />
</MinimalLayout>

<MinimalLayout
  c={c}
  ui="v2"
  reception={{
    width: "wide",
    plate: {
      name: venue.name,
      meta: venue.town,
      mark: { icon: "masks-theater", color: venue.color },
      action: { label: t.rate, href: `/v/${venue.slug}/feedback`, icon: "star" },
    },
  }}
>
  <GuestPage venue={venue} />
</MinimalLayout>
```

Without `ui`, the application remains responsible for its one semantic `main`
landmark and all page styling. Do not add a second language or theme control or a second
legal-links footer to the page. Do not use `MinimalLayout` as an
access-control signal: route middleware, public grants, and share-token
validation remain separate server responsibilities.

### Show the page's one card flat on phones

A standalone page often shows its content in one centered card: an unlock
form, a shared document, a short public form. Give that card the
`standalone-card` class:

```tsx
<MinimalLayout c={c}>
  <main class="flex flex-1 items-center justify-center px-4 py-8">
    <Paper as="section" elevated class="standalone-card w-full max-w-md p-6">
      <UnlockForm />
    </Paper>
  </main>
</MinimalLayout>
```

From Tailwind's `lg` breakpoint (64rem, 1024 px at the default font size) the
card looks as it does without the class. Below it, the card has no border,
radius, shadow, surface color, or padding of its own: the content sits on the
page background inside the page padding, and fields use the full width. It
also stops clipping its content, so the focus ring of a full-width field or
button at its edge stays whole, even on a card with `overflow-hidden`. Page
layout that changes with `md:` switches at the same width, also when a reader
has set a larger default font size. The class works on a `Paper`, on the
`paper` utility, and on a card built from utilities. It is one CSS rule on
unchanged markup, so the page arrives from the server in its final form and
nothing moves afterwards.

Keep the page padding on `main`, not on the card, and do not select the flat
variant from the user agent or in an island. Use the class only for the single
card that is the page; cards inside an application layout keep their frame.
The Core sign-in, password, and consent pages use the same class.

## Use the responsive profile menu

Authenticated users change the theme or language from the profile menu and
can open `/me` for the remaining profile settings. While the installation runs
the Cloud app (the `pwa` application), the menu also shows **App**, which
leads to `/me/security`, where people pair and remove devices. From 1024 px the
menu starts with **Hide sidebar** or **Show sidebar** and its shortcut. A
section without a heading follows with **Privacy screen** and its shortcut
(computers with a mouse or touchpad only) and the **Shared workstation**
switch for this browser. Every entry is one line; a label too long for the
18 rem menu ends in an ellipsis. The privacy timer and the details live under
`/me#screen`. The menu ends with **Sign out** in the danger tone, in a section of its own. Applications do not add their own link to any of these.
Anonymous `Layout` pages expose the same preferences in the header without
profile actions, and `MinimalLayout` pages show them in their footer.
Applications must not add a second theme or language control to their own
content.

The layout places the profile menu with CSS:

- Below 1024 px, the app menu in the header holds Home, the apps, and the
  profile actions; the title row has no avatar.
- From 1024 px, the avatar is the last control of the app bar, below search and
  the panel. Its menu opens beside the app bar and grows upward from the avatar.

With a mouse or trackpad, pointing at or focusing the avatar opens the menu.
On touch screens and other coarse pointers, tapping the avatar opens the same
menu as a dropdown.

## Register navigation

Application navigation comes from `defineApp()`:

```ts
nav: {
  href: "/app/inventory",
  match: "/app/inventory",
  section: "primary",
  requiresAuth: true,
  requiresRoles: ["user"],
}
```

`section` is `primary`, `more`, or `hidden`. The layout filters entries with
the current request identity.

Cloud first filters declared applications by the caller's app access, including
credential limits. Navigation roles may further narrow placement; they never
grant entry. App Skills use the declared access rule, while apps
without a declaration retain their legacy audience. See
[App access](/en/docs/identity/app-access).

The live app registry supplies the navigation. Do not hardcode links to every
other Cloud application.

## Show a count on the app icon

An application can show how many items wait for the signed-in person, such as
unread mentions, as a count on its icon in the app bar and the app grid,
which is also the phone's app menu.
Declare a route the application serves:

```ts
nav: {
  href: "/app/inventory",
  section: "primary",
  badge: "/api/inventory/badge",
}
```

Serve it like any other authenticated route and return an `AppNavBadge` from
`@k2b/cloud/contracts`:

```ts
import type { AppNavBadge } from "@k2b/cloud/contracts";

router.get("/api/inventory/badge", async (c) => {
  const count = await countOpenRequests(c.get("accessSubject"));
  return c.json({ count } satisfies AppNavBadge);
});
```

- **Route:** `badge` is a same-origin path below one of the application's
  `routes`, also after resolving `.` and `..` segments. `defineApp()` throws
  at startup for any other value, and the registry rejects such an entry.
  The browser calls it with the person's session, so the route policy and
  the application's permission checks apply as for every request.
- **Count:** a positive safe integer shows the count, above 99 as `99+`. `0`,
  any status other than `200`, a body without a valid `count`, a failed
  request, and a request still running after a minute show no badge. Keep the
  route cheap: count, do not list.
- **When it is read:** the server render never calls the route and never
  shows a count. After the page loads, the shell reads every badge route of
  the person's navigation once, then at most once per minute while the tab is
  visible, and again when a hidden tab becomes visible after a minute or more.
  Hidden tabs send nothing. Each route has at most one request in flight per
  tab, and each count appears as soon as its own answer arrives, so a slow
  application delays only its own badge.
- **Layout:** the count sits over the corner of the icon, so appearing,
  growing, or clearing moves nothing. In the app bar with names it stands at
  the end of the row and can only shorten the name beside it. Screen readers
  hear it with the app's name, for example "Chat, 3 new".
- **Phone header:** on a phone the app bar is hidden, so its counts are out of
  sight. While any app in the menu has a count or an approval waiting, the
  header's app menu button shows one blue dot instead of a number, and screen
  readers hear "Open apps, new in your apps". When the menu opens on the
  current app's own menu, its **All apps** tab carries the same dot, and that
  tab shows each count. From the `lg` breakpoint the app bar shows the counts
  itself, so no dot appears there.
- **Fresh after a change:** after the person changed what the badge counts,
  for example by reading a conversation, call `refreshAppBadges()` from
  `@k2b/cloud/browser/app-badges` so the app bar agrees with the page at once.
  Calls while a read is still running share one more read after it, so
  frequent calls never stack up requests. It does nothing in a hidden tab or
  outside the Cloud layout.

An application without `badge` renders exactly as before. A badge is a hint to
open the application, not authorization or a live view; the application's own
pages show the current state.

## Personalize the app bar

The desktop app bar sorts ordinary apps alphabetically using the current UI
language. An application's `nav.section` supplies the default: `primary` is
shown, `more` stays in the launcher, and `hidden` is never offered. Users can
open **Apps → Customize app bar** from any application, including the
dashboard, to show or hide individual available apps. The subtle settings icon
at the top right of the launcher opens the editor. Newly installed apps follow
their declared defaults.

App bar shortcuts form a separate, ordered list above the ordinary apps, with
a divider between the two groups. Pinning an app removes its duplicate from
the ordinary list. Links to individual pages can coexist with their
application. Dashboard shortcuts remain independent.

The editor is one list in the app bar's order, a sheet on phones and a dialog
from 64 rem. It starts with **Show names in the app bar**, on by default,
which allows the app bar with names on windows from 1680 px; phones have no
app bar, so the switch shows from 1024 px. Then come:

1. the administration's entries, with a lock and "From the administration,
   always there", which a person cannot change;
2. the person's pinned entries, each with a grip that reorders them by
   dragging or with the arrow keys (see `SortableList`). A pinned app has an
   active pin that unpins it; a link has **Edit** and **Remove**, and its form
   opens in the list;
3. **Add link**, directly below the pinned entries;
4. after a gap, every other app by name, with a pin and a switch. A hidden
   app stays in its place, paler, so nothing moves under the pointer;
5. **Reset app bar**.

Every change saves at once, one after another, and the app bar beside the
editor shows each saved change: it is the preview. There is no save button,
and closing never asks; changes still waiting keep saving. The header says
**Saves instantly**, **Saving…**, **Saved**, or **Not saved**. When a change
meets settings that another tab saved, the editor loads them and applies the
change again, so that tab's changes stay. Any other failure takes back only
that change: a notice above the list names it, or counts several, with
**Try again**, which saves each of them once more, and every affected row
carries a red dot. The next change starts from a fresh read, because a failed
write may still have reached Core; a failed change that the stored settings
already contain needs no retry and loses its mark. A failure after the editor
closed shows a toast whose **Open** reopens the editor with that notice. Each
person in a document has their own changes; another person never sees them. **Reset app bar** saves the
default app selection and an empty shortcut list at once and offers
**Undo** in a toast; the names setting stays as it is.

App and shortcut hints open immediately to the right on hover or keyboard
focus. The app list scrolls when space is limited, keeping the launcher and
global controls reachable. The app launcher (**Apps** on the desktop, the
app menu on phones) shows app bar shortcuts as ordinary app tiles: they come
first, in their app bar order, and the other apps follow. A pinned app appears
once, in its pinned place. A link shortcut takes the same tile, with its own
icon and a tone derived from its ID, as an app without an accent does.

Core stores these preferences per user; the platform loads them before SSR
through a shared Valkey cache. Applications do not need to fetch or
persist navigation settings themselves. Apply the Core migration before
starting applications built against this layout. Unavailable apps are omitted without
removing their saved preferences. Showing or pinning an app does not grant
access to its routes or resources.

The self-service API is `GET /api/me/rail` and `PUT /api/me/rail`. The snapshot
contains `revision`, `visibility` (app IDs mapped to booleans), `shortcuts`,
and `showNames` (a boolean; a write without it saves `true`).
Writes must supply the revision read previously; a stale revision returns
`409`. Core derives the user from authentication. Settings have a 16 KiB
serialized page budget; links accept absolute paths and HTTP(S) URLs without
embedded credentials. App shortcuts resolve metadata from the current,
authorized registry.

## Provide global app bar shortcuts

Administrators open **Administration → Apps → Navigation** (`/admin/apps/navigation`;
the old address `/admin/rail` leads there) to create,
edit, reorder, or remove global shortcuts. Each shortcut points to an available
app or a link with a title and icon.

The full-width table lists shortcuts in their app bar order. New shortcuts
are visible to **All signed-in users** by default. Turn on **Restrict audience**
to show the permission editor and select individual users or groups. Turning
the restriction off makes the shortcut visible to all signed-in users; draft
selections are retained if you turn it back on before closing the dialog.
Nested group membership is respected. An enabled restriction with no selected
audience makes the shortcut visible to nobody. Existing restrictions are preserved. Audience changes and shortcut edits
are saved together; closing the dialog discards unsaved changes after
confirmation. Concurrent changes return a conflict instead of overwriting
another administrator's configuration; reload the page before trying again.

Global shortcuts appear before personal shortcuts in the desktop app bar and
the app launcher. Users see them under **Provided by the administration**
in their personal editor and cannot change or remove them. Resetting personal
settings preserves global shortcuts. An app pinned globally and personally is
shown once, while the personal pin stays saved and reappears if the global pin
is removed. Unavailable apps remain omitted. A shortcut's audience controls its
visibility; the destination still enforces its own authorization.

The Core admin API is `GET /api/admin/core/rail` and
`PUT /api/admin/core/rail`. The snapshot contains `revision` and ordered
`entries`. Each entry has a `shortcut` and an `access` list. Write each grant
as `{ principal, permission }`; returned grants also carry IDs and display
metadata. Only `read`
grants to users, groups, or the authenticated audience are accepted. Writes
replace the complete configuration and require its current revision. The
personal `/api/me/rail` API remains separate and accepts only personal settings.

Apply the Core `rail-shortcuts` migration before restarting applications with
this platform version. The migration adds the shared shortcut tables and
transactional cache versions. The existing identity query reads the current
global and personal versions together with the user. A warm per-user Valkey
snapshot therefore avoids additional rail database round trips, including the
personal preference read. Changes to global shortcuts, grants, and group
membership invalidate old generations transactionally. Personal changes
invalidate that user's snapshot. A late cache refill cannot overwrite a newer
generation. Unused cache entries expire after five minutes; a Valkey failure
falls back to Postgres. This cache does not replace the normal identity checks.

The admin page explains this behavior and offers **Clear cache for all users**.
`DELETE /api/admin/core/rail/cache` requires an administrator at both the route
and service boundary. It changes the shared cache generation with one database
update, without enumerating users or Redis keys. It leaves the configuration
revision unchanged, so open editors can still save. Subsequent requests rebuild
their snapshots; invalidated entries expire within five minutes.

Keys use `appglobalcache:user:<userId>:rail:v1:<globalVersion>:<personalVersion>`.
The common `appglobalcache:user:*` prefix reserves a namespace for per-user
application caches; `rail` identifies the current payload. Other payloads can
be added separately when needed. To inspect keys, operators can use
`redis-cli --scan --pattern 'appglobalcache:user:*'`. Prefer the admin action for
invalidation: a concurrent request cannot refill the active generation with
old data. Prefix deletion alone does not provide that guarantee.

Changes take effect on the next server-rendered navigation or reload. Already
open pages are not pushed administrative changes. Saving personal settings
still updates the current page immediately and preserves its managed entries.
The personal snapshot and global configuration each have a 16 KiB budget;
managed shortcuts add at most 16 KiB to the page's personal rail snapshot.

## Render an admin page

```tsx
<AdminLayout c={c} title="Inventory">
  <h1 class="text-base font-semibold text-primary">
    Inventory
  </h1>
  <InventoryAdminPanel />
</AdminLayout>
```

`AdminLayout.title` names the page. Admin is the root of its area, so every
admin page is one level deep and shows no way up, whichever app owns it; the
admin sidebar leads between the pages. Admin pages skip the document
cross-fade so the sidebar accepts the next click as soon as the page appears.
The page renders its own heading.
The admin shell stays within the viewport, with independent sidebar and content
scrolling. For a bounded child such as `SettingsPage`, pass `scroll={false}` to
`AdminLayout`: the child then owns content scrolling and its fixed save footer.
The default remains `scroll={true}` for ordinary admin pages. Set `contentClass`
when the page owns its content insets; it replaces the default shell padding.

### An admin page on v2

`AdminLayout ui="v2"` (provisional, like `@k2b/ui/v2`) is the admin shell for a
page built with `@k2b/ui/v2`. The v1 workspace and admin sidebar stay away; the
page's island returns one `AdminWorkspace` (from `@k2b/cloud/ssr/islands`) in
place of its own `Workspace`. Build its `nav` on the server with
`adminNavigation(c)` from `@k2b/cloud/ssr` and pass it to the island as plain
data:

```tsx
// page.tsx (server)
<AdminLayout c={c} ui="v2" title={t.storage}>
  <StorageScreen nav={adminNavigation(c, sections)} data={data} />
</AdminLayout>

// StorageScreen.tsx (island)
<AdminWorkspace nav={props.nav} head={<Bar end={<Button variant="primary" icon="plus" label={t().add} href="?bucket=new" />} />}>
  <Pane label={t().storage}>…</Pane>
</AdminWorkspace>
```

The admin bar is the same as the v1 sidebar: the same groups, links, order and
counts, the open page current. An administration area passes its sections as
the second argument (`{ label, icon, href, current?, dot? }`); they stand one
level in under the area's entry, so the way to the other admin pages stays in
the sidebar. Where it does not fit beside the columns, the bar becomes the
workspace's drawer; on the phone it leaves the page and the phone bar's title opens it as
the shell's menu, from the first render. `scroll`, `contentClass` and `ownMain`
do not apply to a v2 admin page.

The admin sidebar shows **Set up** (base settings, storage, sign-in, outgoing
mail with its email templates, announcements, AI), then **Operations** (apps
with their navigation, maintenance mode, Observability, People), then app-owned
groups, and last **Settings per app** with one entry per app's `adminHref`.
`/admin` has no page of its own. It opens the Observability overview where
Gateway Ops serves it, and the Apps page otherwise, and keeps the parameters of
the link.

App-owned admin groups come from `adminNav` in the application declaration.
A group may declare `section: "ai"` or `section: "observability"` to contribute
its links to that shared area instead of creating a separate navigation group.
`section: "people"` places the page of an application that manages accounts
and groups under Operations; its link may point to the application's own page
outside `/admin`, so the page stays available to every role the application
admits. This placement is available to any application and does not grant
access; its routes and services still enforce their own permissions. Omit
`section` for an independent group.

## Build an administration area

An administration area groups related admin pages: its sections form a first
column, and the open section sits beside it as `AppWorkspace` levels.
`AdminArea` from `@k2b/cloud/ssr` renders the admin layout, the first column and
the levels; the owner builds every section's content by hand. `AdminAreaPane`
is the page level: its title is the page title, and its content starts at that
title's edge, so a form inside it adds no side inset of its own.

```tsx
<AdminArea
  c={c}
  label="Inventory"
  sectionsLabel="Inventory sections"
  href="/admin/inventory"
  groups={[{ items: [{ id: "stock", label: "Stock", href: "/admin/inventory", icon: "ti ti-box" }] }]}
  current="stock"
  title="Stock"
>
  <AdminAreaPane label="Stock" saveStatus>
    <StockSettingsForm />
  </AdminAreaPane>
</AdminArea>
```

Each section has its own address under the area, such as
`/admin/inventory/stock`, and keeps its selection in the URL. An item's `mark`
(`"warning"` or `"error"`) shows a dot that names `markLabel` to screen readers.
`AdminAreaPane` fills the width beside the first column. A list with a detail
level adds its own `AppWorkspace.MainPane` and a `minSize`, so a wide list pushes
the first column aside instead of being squeezed.

A settings form in an area saves with a button in the level head. Build its
state with `createSettingsDraft` from `@k2b/cloud/ssr/settings-draft` in the form
island and set `saveStatus` on `AdminAreaPane`: the head then shows
`SettingsSaveStatus` with the state, Discard and Save, and a phone shows them at
the bottom of the level. Put `SettingsSaveOutcome` from
`@k2b/cloud/ssr/SettingsSaveOutcome` above the form. A save that writes several
values reports each stored step with `commit`; throw `SaveRejected` when the
server refused the write, and any other error when the outcome is unclear, so
the person checks the current state instead of saving twice. One form per page
registers with the head. A changed draft asks before a page swap or a document
load leaves it. To move to another page after a save, wait until `saving()` is
false: until then the draft counts as unsaved.

## Use anchors for navigation

Navigation controls start as anchors with an `href`. A link must work before
the page's islands mount and support open-in-new-tab.

Use enhanced navigation only inside an island that also updates its own state.
See [URL state and navigation](/en/docs/frontend/url-state-and-navigation).

## Show the container an app works in

Use `AppWorkspace.SidebarSwitcher` when the app works inside one container
chosen from several and the sidebar shows that container's contents: a
notebook's pages, a base's tables, a mailbox's folders, or a venue. When the
containers are themselves the objects, list them as sidebar rows instead, so
another one is one click away; Spaces lists every Space this way. Put the
switcher first in `SidebarDesktop`, above the navigation for that container.
It replaces
app-made **All …** sidebar rows with one head and a panel of containers and
actions. Offer **New …** only to people who may create, and **All …** as a
link to the overview.

Filters, projects, and lists that are ordinary sidebar destinations remain
rows. Apps without a current container need no switcher.

Load options on demand through `onLoad`, leaving `options` undefined while
waiting; ignore repeated calls during a request and pass `error` when it fails.
Pass the same props to `createNavigation({ items, switcher: () => switcher })`
and register that navigation with `WorkspaceNavigationProvider` so phones get
the same head in the host menu. See the
[Switcher example and API](/en/ui/layout/workspace#switcher) for placement,
search, and keyboard behavior.

## Mobile workspace menu

Below 1024 px, the header launcher hosts the current application's navigation
and an **All apps** switch. Pages with `WorkspaceNavigation` also turn the
phone title into **Name ⌄**, which opens the same menu. Other pages keep the
plain title. An overview sidebar with `mobile="stacked"` shows a horizontally
scrolling row of object chips above the content below 64 rem; **All** opens
the complete sidebar in a bottom sheet below 64 rem and a centered dialog
from 64 rem. On phones, an outer `mobileSurface="flush"` workspace puts this
object row on the shell above the content card. Declare its `Head` after the
sidebar: view tabs stay inside the card, and server, keyboard, and hydrated
order agree. Contained workspaces keep their own surface.
From 1024 px the app bar and the workspace's own
navigation take over. The mobile workspace uses the full canvas without a
second application title or exterior frame. See [Application shells](/en/docs/frontend/application-shells#supply-mobile-navigation)
for the SSR snapshot and island-owned action APIs. `@k2b/ui` remains independent
of Cloud; Cloud owns registration, the launcher, and menu history.
