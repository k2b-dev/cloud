---
thumbnail: frame
---

# Frame

The working surface of an app: its places in the sidebar, its views and the one main action in the head, and the columns below. Every v2 screen is one `Workspace`; everything else stands in its slots.

## The frame of an app

Open orders of a workshop: the sidebar holds the app's places, the head holds the views as tabs and "Neuer Auftrag", the list has its status row, and the open order stands beside it. What is open is in the address, so reload and back show the same. Switch the state: with nothing open, the detail's place says so, and nothing moves when an order opens.

<Example recipe="frame" height="560" default="Open" />

## Narrow the sidebar to its rail

The sidebar never leaves the page on a wide screen. Its seam moves its width down to its minimum. With `collapsible={navRail}` on the `Workspace` (off by default; `navRail` brings the code of the rail along) the seam goes one step further: dragged below half the minimum it snaps to a rail of symbols, 56 px wide, and dragged out again it opens the sidebar at least at its minimum. No button does it. The seam is a separator in the Tab order, named "Seitenleiste – ziehen oder Eingabe für die Symbolleiste": the arrows move it, the arrow past the minimum narrows the sidebar and the other arrow opens it, Enter does both, and Mod+Alt+S does the same from anywhere. A focus on something the rail does not show goes to the seam. Cloud keeps the state in the app's workspace cookie, so the next page comes with its rail from the server; the page's `WorkspaceLayout` names that cookie (`sidebarCookie`), so a change counts at once, also one made before the frame has loaded, and changes nothing else in it.

The rail keeps the sidebar's ground and lines. The app's mark stands on top, then the main action and the search, then the places, each in a cell of 44 px. A symbol shows its name and count beside it under the pointer and with the keyboard's focus. A count is a small mark. A thin line parts the groups. A fold opens as a menu to the side. The open place, or the fold that holds it, carries the app's tint. The deeds of entries and groups are in the open sidebar.

Pass `navRail` only where the symbols tell the places apart. It has no effect while the `Nav` holds something without a symbol: a fold, a `primary` or one of the `actions` without an `icon`, a `tree`, a `list` of the app's own rows, a `switcher`, or a `search` field. A `quota` shows in the open sidebar only. The menu of a fold needs the `Workspace` in an island.

## Narrow window and phone

The workspace decides from its own width, on the server's page too, so nothing jumps when the page comes alive. Switch the example to 1024 and 390 px to see each. On the phone, stacked panes use the full width of their split even when a pane’s fixed or minimum desktop width exceeds it.

- **Narrow window:** where the sidebar at its default width does not fit beside every column at its minimum, it becomes a drawer behind a button at the start of the head, or stands as its rail with `collapsible={navRail}`. A workspace without a head draws no row for that button: it stands at the start of the first column's head or status row, which moves its content past it. A declared `detail` counts also while it is closed, so the sidebar does not jump when an entry opens.
- **Context column:** in a split of one main column and a `Pane side` after it, the context stands beside only where the split holds both at their default widths. The split asks its own width, so a host's rail or the sidebar beside it counts. Write both columns in a `Pane.Split`: without one, `side` does nothing, the context column stands under the main column at every width and leaves it a sliver. With less it gives way to the end of the main column at its full width, and the split scrolls in one piece: the main column is never squeezed, and nothing hides. `side={{ from: 1400 }}` asks for a large screen (a table that needs its room). It needs no room of the workspace, so the sidebar never becomes a drawer for it. A list, its reader and an info column stay beside each other as before. Put `side` on the inner column only: an outer `Pane detail` with `side` becomes the list's context column and moves under the list. A split with no measuring place above it (in a dialog, a sidebar, outside a `Workspace`) never gives way.
- **Context column as a drawer:** a context column that does not belong under a long list, such as the figures beside a list of receipts, gives way to a `Button opensSide` in the main column's head or status row. While the split stacks the column, the column is not there and the button is. The button opens the column as a drawer from the end of the window, as wide as the column, and on the phone as a sheet. The same head, tabs, search, status, content and foot move into the overlay together. Its close button, Escape, a press outside or a wider split closes it. To close after a successful choice, call `closeSide(event.currentTarget)` from the row or pass a ref inside the side pane. A ref to the main pane has no effect. The field values and scroll position survive the move. A visible column stays open. Beside, the button is not there. The stylesheet decides from the split's own room, so the server's page and the live page show the same. What stands in the split can read how it stands: wrapped, the split sets `--k2-stacked: 1` (on the phone every split does).
- **A split inside a column:** a column whose content is a split (a list of folders beside the files) asks the workspace for what the panes of that split need beside each other, so the sidebar becomes a drawer before the split runs past the window. Where the split still cannot hold every pane at its minimum (a pane without a width at 400 px) with the lines between them, also from 1024 px on, its panes stand one under the other at the full width and the split scrolls in one piece: the split asks its own width, not the window's. A split that holds a detail, and one in a dialog, keep their panes beside each other. A detail in it counts through the workspace's `detail`, open or closed (Files: `detail={320}`), so the sidebar does not jump when it opens. What stands in a dialog or a popover asks the workspace behind it for no room. Where the split is all the column holds, such as a record's document beside its facts under the record's head, each of its columns scrolls on its own from 1024 px: the head and the other column stay where they are. A `scrollKey` for its place goes on the pane inside the split; one on the column around it keeps the phone's page. With anything else in the column (cells before the split, a head that scrolls away, a foot) the column scrolls in one piece, and on the phone the page scrolls as one.
- **Across list and detail:** `top` holds what belongs to the page as a whole, such as the figure of a mirror with its last sync and its exceptions. It stands under the head and spans every column, so it keeps its place and its width when an entry opens beside the list; a line parts it from the columns. On the phone it scrolls away with the list and gives way while an open entry is the page.
- **A detail that grows:** the same part inside a `Pane detail`, under its one head: what it is on the left, who and what happened in a `Pane side` on the right. From a window of ~1680 px beside a list of 640 px it stands in two columns, below that in reading order.
- **Phone (below 1024 px):** the sidebar leaves, and every head action stays (`keep` is deprecated and changes nothing). The main action floats at the bottom right from `Workspace primary`, except on a page that shows a pane's foot marked `footFixed`: the form's buttons stand fixed at the bottom there, and they are the page's main action. The floating action's twin in the head or in a status row carries `floats` and leaves there. A floating action with `items` opens them as a menu and ends in a menu's chevron, as its twin does. In a record's head (`RecordHead`) it leaves only where the workspace shows the floating button: an open entry whose workspace has no `primary` keeps its main deed in its head. A twin that holds the focus as the page narrows to the phone hands it to the head's "…". A head gives way only when it holds nothing but where the page stands: its path, its search and that twin. Any other control, such as a menu "…", keeps the head at its height. The list is the page; an open entry is a page of its own.
- **Standalone phone navigation:** a workspace with a sidebar supplies its menu button beside the location and views in one 44 px head, already at its final height in the server render. Put the location and `Tabs` in an `Inline` in `Bar start`: the active view's mark sits on the head's line, with 16 px between the location and first view on the phone (12 px on the desktop). It opens the same sidebar in a navigation sheet. Escape, a swipe or choosing an entry closes the sheet; its search, folds and scroll state stay. A host that already supplies a phone bar marks the v2 scope with `data-k2-host-search`, `data-k2-host-menu` or `data-k2-host-navigation`, as Cloud does, to keep one menu button, including inside nested `k2-ui` scopes. Use `data-k2-host-navigation` when the host offers neither search nor a page menu.
- **Wide lists** can show three-line rows on one line beside an open detail. Pass `onTabularChange={setTabular}` to the list `Pane`. The pane uses table rows at a desktop column width of 768 px, including before hydration. Leave the signal undefined until the first measurement. Render both search placements initially and use a container query to show the table search at that width. The first measurement tells the app which field to keep. With `width={{ min: 320, default: 432, wide: "table" }}`, a list beside a detail starts at 41% of the viewport when the split has at least 1400 px. The list stays between 768 and 1100 px until you move the grip. Enter restores the responsive default.
- **Default preview:** `Pane detail detailDefault` shows an automatic selection beside the list on wide screens. On the phone the list stays visible and the preview stays hidden; remove `detailDefault` when the address names an explicit selection.
- **One way back:** on the phone, the open entry's `Pane back` is the one way back to the list, with the list's address as `href`. Mark the close × of its head `Button closes`: it gives way there, so there are never two.
- **Details as a sheet:** a detail that belongs to what stays beside it, such as a note's details, takes `phone="sheet"`: on the phone it opens as a sheet over the note instead of a page of its own. The note stays in sight behind it, dimmed, with its head; the sheet starts 14 px below the top with a grip and scrolls inside. A swipe down, a tap on the dimmed note, Escape and its head's × (`closes`, which stays here) all take its `back`, and while it is open the focus stays inside. It is a sheet from the server's first picture, so nothing moves when the page wakes; on a wide screen it is the detail beside as before.
- **Narrow head:** below 600 px a head control with a symbol keeps only the symbol; its words stay its name. A menu keeps its chevron.
- **The bar names the page:** a pane with `back` and no `head` of its own, such as an editor whose name stood in the workspace's head, shows its `label` after the way back on the phone: "‹ Werkstatt  Notizen.md". The way back takes at most half the bar and is cut first; its whole name stays its hint.

## Keep dragged widths on reload

Use `Pane.Split persist` for pane widths. For table columns, use [`createTableLayout`](/en/ui/v2/lists-and-tables#table). Read the request cookie on the server with `readWidthCookie(cookieHeader, key)` from `@k2b/ui/v2`. Pass `{ key, widths, max }` to `persist` on both the server and the island; pass only the decoded widths to the browser. The server already renders the retained widths, and hydration never reads a newer browser cookie to change them. A server-only workspace uses `attachWorkspaces()` to make its grips live and writes the same cookie.

```tsx
const persist = { key: "orders-list", widths: readWidthCookie(cookieHeader, "orders-list"), max: 640 };
<Pane.Split persist={persist}>
  <Pane label="Orders" persistIndex={0} width={{ min: 240, default: 320 }}>{orders}</Pane>
  <Pane label="Order">{detail}</Pane>
</Pane.Split>
```

Give each layout a stable, app-prefixed key of 1–64 letters, digits, underscores or hyphens; change the key when its meaning changes. Give each persisted pane a unique, stable `persistIndex` from 0 to 63; a pane without one stays transient. Keep its index when conditional siblings open, close or remount. `max` is the application's largest retained width in CSS px, at least each resizable column's minimum. The grip also respects the available room. Missing or malformed values keep today's defaults; finite numbers are rounded and clamped to the column minimum and this maximum. Fixed panes keep their declared widths.

One `k2_widths_<key>` cookie holds a URI-encoded JSON array of pixel widths by pane slot (`null` for unchanged columns), at most 64 entries and 2048 encoded value bytes. Writes reuse `@k2b/stdlib` cookie utilities: one year, `Path=/`, `SameSite=Lax`, and `Secure` on HTTPS. Keep a small fixed set of layout keys per app. These preferences belong to the browser, contain no domain data and grant no access.

## No head without a reason

A head stands above the columns only when it adds something: the views of a list, the identity of a record with its facts or tabs, a list's filters and order. Where it would only say where the page stands, with a search and the main action, leave `head` out: the current row in the sidebar shows the place, and the workspace draws no head row on any width.

- The main action and the app's search stand at the top of the sidebar, as symbols at the end of the app's name: `Nav primary` and `Nav actions`. The search opens Cloud's search with the app as its scope (`requestGlobalSearch({ scope })` from `@k2b/cloud`), never a field of its own.
- On the phone the sidebar leaves: `Workspace primary` floats, and the shell's search stands for the app's. Pass the main action to both.
- A head row never carries only actions. The workspace's `head` and the list pane's title row are different places: a `Bar` without `start` in the workspace's `head` takes a row of its own for a "+" and leaves the top left empty. Where the action belongs to one list and cannot be `Nav primary` (a sidebar shared by many lists, such as the admin's), put it in that list pane's `head`, beside its `status`: it then ends the title row ("5 Buckets … +"), and its twin of `Workspace primary` carries `floats`. A pane without a status gives its head a `start` that names what is open.
- "+ Filter" follows the same rule: a `FilterBar` with nothing set beside the list's `StatusRow` ends that row, before the pane head's action ("3 Mails … + Filter Aufbewahrung"); set filters take a row under it.
- `measureV2Layout` reports a head row of actions alone, a head row with nothing in sight (its one action floats away on the phone), and "+ Filter" in a row of its own above the status row.

## Tabs or path?

### Tabs

- Views of the same thing: "Offen", "Diese Woche", "Erledigt", or the areas of a record.
- They stand in the head `Bar start` beside the actions, or as the `head` of a `Pane`.
- A tab without room hides whole and joins the menu tab ("Weitere"); its focus moves to the menu tab, never to the page.
- The open tab stays on the line; it moves up beside the tabs that leave it room. Only where not even it has room does the menu tab stand for it.
- The page the server sends is the page the browser keeps: before the browser first paints, `foldScript` folds every head as the live page does, its tabs into the menu tab and its buttons and people into "…", and turns every way of `Steps` whose words do not fit across down, so nothing in a head or a way moves when the page comes alive. A way on a page that never comes alive keeps folding for a new width, since it needs no script to run down. Until then it folds again for a new width or a font that arrives late. Cloud puts `foldScript` in the head of every page; a page outside Cloud adds `<script>${foldScript}</script>` to its `<head>` itself. Each `Workspace` sends one line that calls it; without the script that line does nothing and the heads fold once the page is alive. A head of a page that never comes alive stays unfolded; on a wide screen the tabs before its open tab narrow first, so the open tab stays whole. A focus that a reader put in a head before the page came alive stays there.
- The 2 px line uses the app's readable ink in each theme, including on the menu tab that stands for the open tab; without an app colour it keeps the default blue.

### Path

- Where a sub-page stands: "Lager › Halle 1"; the last item is the page itself.
- It stands in the head `Bar start` instead of tabs, and takes the room the actions leave; the actions keep their words.
- Without room the places before the page shorten first, each down to its own width or 12 characters; the page itself shortens last, with "…".
- When the places do not fit even at that least, they go into a "…" that opens them as a menu: first the ones between the first place and the parent (from four places on), then all of them. The server sends every place, shortened; only a path without room even so folds, once, in the browser.
- On the phone the shell's bar can name the page. A standalone workspace with a sidebar keeps its path beside the menu button.
- In an `Inline` with a chip after it (a folder's sharing) the path behaves the same; on the phone it gives way there too while the chip stays.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Workspace

One per screen: the sidebar, the head, the main action, and the columns; it turns the sidebar into a drawer where it does not fit.

With `accent={pageAccent(color)}` the page speaks in a colour from data instead of the app's, such as the colour a place chose for its visitor page. `pageAccent` is a part of its own, so a page without an accent loads none of its contrast work. The accent reaches the primary action, the open row's tint, `Text` and `Band` `tone="app"`, and the bars of a `RangeBar`. The readable tones are computed where the colour arrives, on the server too, so the first paint is final. The primary's words are white or near-black, whichever keeps 4.5:1 on the colour; a colour on which neither does is darkened until white does. As text the colour is darkened in light and lightened in dark until it keeps 4.5:1 on the surface and on its tint, and a bar's quiet tone keeps 3:1, also on the blue tint of a chosen row. A primary that would vanish on the surface, such as a pale yellow on white, gets an edge of its colour at 3:1. Focus rings and the colours of states stay, and dialogs and menus rendered outside the Workspace keep the app's colour. For an `Avatar` or a `Mark` in the accent, pass `color: "var(--k2-app-text)"`. Only `#rrggbb` or `#rgb` counts; any other value leaves the app's colour.

<Props of="Workspace" />

### WorkspaceLayout

Cloud’s `Layout ui="v2"` supplies this wrapper. In a standalone host, pass the saved `sidebarCollapsed` value on the server so the sidebar starts in the same state after hydration.

<Props of="WorkspaceLayout" />

### Pane

A column that scrolls, with no padding: a head, a status that stays, a `width` inside a split, and `detail`, `back` (on a wide screen too with `wideBack`) and `side`.

A quiet `Text` note in `foot`, without `footFixed`, wraps in its own area below a `Canvas height="fill"`. The drawing scrolls above the note, and the pane supplies the separating line.

For a status and a limit below a table, pass one `Bar` with both `start` and `end` to `foot` and leave out `footFixed`. The two sides reach the edges of the pane. If the rows fit, the bar sits at the bottom, even when a `Button opensSide` takes the place of the second column. For a longer table, scroll past the last row to reach the bar. A bar with just one side stays aligned with the form fields.

A pane's `head` and its toolbar (a `StatusRow` or `FilterBar` as its `status`) are one block: the head's `Bar` stands the toolbar between its start and its end, with no line between them, one line under the block, and the two rows close together. Where the pane is 1080 px or wider (a window of 1440 px with the sidebar open), they stand in one row: the path, then the toolbar, then the head's actions; the Tab key follows that order. A `FilterBar` stands in the head's row on every width while nothing is set ("+ Filter", how the list shows). Below 480 px of pane on a wide screen (a list beside its detail), the quiet `FilterBar` and a selection share a status row under the head's line instead, so the head keeps its one row beside the detail's, and choosing moves nothing. Once a filter is set, its statements take a row of their own under the head on every width, as on the phone: they wrap there and are never cut, and the head's start and end stay where they were, so only the list moves down by that row. A head of actions only (a `Bar` without `start`) always shares the toolbar's row. Any other status, such as the state of an open entry, keeps its own row under the head, with no line under it: the head's line parts the head, and the rows or column heads after it draw theirs. Only a status of tabs keeps the line under its tabs. So give the head of a list's pane to the pane (`Pane head`), not to the workspace, when the pane has a `status`. The head's search is `HeadSearch` in the head's `end`, with a `label`: it stands as its symbol, named by its label, and opens over its neighbours when pressed or with "/". Its words keep it open in the row, and Escape leaves it with its words. A menu at a search's end (a filter) keeps the field open while the menu is open, also on the phone, where the menu opens as a sheet. Its code comes with it, so a page whose heads have no search loads none of it. A row keeps its height when it carries a deed: on one line the time stands at the end and the deed after it; on the phone the deed takes the row under the text.

`print` makes the pane what the page prints, such as the open conversation of a reader. On paper the pane stands alone at its full length, with its head's title, its status and its content. The page around it does not print, also outside the v2 scope (a shell, toasts, a dialog). Its controls do not print: buttons and menus, fields, the way back, tabs, chips that only act, and the filter bar's deeds. Rows and notices stay whole on a page, and paper is light, also from a dark page: v2's dark theme is for the screen only. Any print prints the pane: an app's "Print" button only calls `window.print()`, and Ctrl+P or the browser's menu do the same. One pane of a page has `print`. It changes nothing on screen. Content that is folded away, such as older messages, does not print by itself: show it from `beforeprint` to `afterprint`. A virtualized list must render all its rows when printing; `VirtualFeed` does not yet ([#4620](https://github.com/k2b-dev/cloud/issues/4620)).

`wideOnly` makes a pane a task for a computer, such as setting up a table: on the phone its content gives way under its head to one sentence beside a screen in the app's mark, or to a note with a `title`, the sentence and a way out (`action`, such as "Zur Tabelle") in the middle of the column. Server and phone draw the same, so nothing moves when the page comes alive.

<Props of="Pane" />

### Seam

Use a `Seam` between two columns in a custom layout inside `Canvas`. A `Pane.Split` already supplies its own divider.

<Props of="Seam" />

In this excerpt the preview follows the divider. Give the preview column the width from `width()` in pixels and reserve 1 px for the divider. Set `after` so dragging left widens the preview.

```tsx
const [width, setWidth] = createSignal(360);

<Seam
  label="Preview width"
  after
  value={width()}
  onChange={setWidth}
  min={240}
  reset={360}
  max={(row) => row.clientWidth * 0.6}
/>;
```

Focus the divider and use the arrow keys to resize. Press Enter or double-click to restore the default width, subject to the 60% maximum. Switch to a single column when the two minimum widths no longer fit.

### Board

Tiles of an overview that the person arranges, such as the widgets of a start page: each tile a framed block with its mark, name and source in its head, "↗" to its own page, and its content below (a `List`, `Facts`, `Text`, or a state: `Loading`, `Failed`, `Empty`). A tile is `small` (one column), `medium` (two) or `large` (two columns and two rows); a row is 172 px, and the rows of a `List` in a tile are 38 px, so a tile of one row height holds three of them with their actions. The board has four columns from about 960 px, two below; on the phone a medium or large tile takes the whole width, two small ones stand side by side, and each is as high as its content. The board stands directly in its `Pane` and fills it on a quiet ground.

With `arrange` the board is arranged: each tile gets its grip, its sizes (S, M, L, as many as it offers), "Einstellen" where it has `onSettings`, and ← → ×; its content rests. Tiles move by drag at the grip (touch too), or on the keyboard: Space lifts the tile in focus, the arrows move it, Space drops it, Escape puts it back, Delete removes it. Every step is announced. The board holds no order of its own: `onOrder`, `onSize` and `onRemove` report each change, and the page saves. A long press on a tile while it is not arranged calls `onArrange`. Arranging moves no tile. `empty` stands in the board's room when it has no tiles: a sign, a title, one sentence and the way to add. `foot` holds quiet things under the tiles, such as legal links in an `Inline`. `BoardSizes` is the same S M L choice for a place that offers a tile before it stands on the board, such as a row of a widget gallery. Its code comes with it, so a page without a board loads none of its drag and drop.

<Props of="Board BoardTile BoardArrange BoardSizes" />

### Bar

A bar of fixed height with one line below and two places, `start` and `end`; its height comes from its place. The `start` keeps a least: its name at `--k2-start-least` (16ch), or its open tab. Buttons of the `end` that do not fit beside the whole `start` move into a menu "…" at its end, in their order, or into the end's own `Menu` "…" (one without a symbol of its own, whatever its `label`) as its first section, so a bar never shows two "…" (an end made outside the `Bar`, in an island of its own, gets the bar's "Mehr in dieser Leiste" instead); the primary action, a closing ×, a menu and a search stay; people shown in the end (an `Avatar` that is no button) give way with the buttons, unlisted. Only when nothing more can fold does the `start` shorten its words with "…", down to its least, never to nothing. In a workspace's head the tabs go first, whole tab by whole tab into "Mehr", and the title last, so a Space's name keeps its words beside its views.

In a head, the tab labels, buttons and search field sit in the middle of the row. The active tab’s mark stays on the bottom line. In a compact phone head the search frame leaves room for the focus ring while the input keeps its 44 px touch target.

To keep a list title beside its views, put `<Text type="lead">` and `Tabs` together in the `start` of the bar in `Pane.head`. When the pane is narrower than 600 px, the tabs get the full width of a second line. The title and actions stay on the first line. Extra tabs still go into the More menu.

<Props of="Bar" />

### Path

Put the breadcrumb trail in `Bar start`. Set `href` on each parent and finish with the current page’s label.

<Props of="Path" />

### HeadSearch

Put the page search in the head’s `Bar end`. Pass `label`, `value` and `onInput`. Outside fields and overlays, **/** focuses the first visible head search. Escape leaves the query in place.

<Props of="HeadSearch" />

### Nav

The app's places in the sidebar: groups with a heading and a deed, counts, dots, folding entries and a foot. It is compact on every app: entries 32 px high and 2 px apart, a 16 px symbol, each level 16 px further in, counts in the entry's own size (4 px apart where the pointer is coarse). A `search` stands under the app's name, across the column. A `switcher` holds the container the page works in, such as a base with its way to switch: it stands under the app's name, over the first group, as a `Menu switches`, which ends in the up and down sign (⇕) instead of the chevron of a menu of deeds. The `primary` action, such as "Neuer Chat", is an icon button at the end of the name's row, its label its name and tooltip; on the phone it floats as the `Workspace` `primary`. A `list` holds the app's own rows after the groups, such as Chat's conversations: they reach the column's edges, part with a line from their text on, and scroll on their own above the foot. With `phone: "page"` the list with its search is the phone's page.

<Props of="Nav NavGroup NavItem" />

Use `navTree({ label, items, current, stickyRoots: true })` for a long tree whose top-level names should stay in view while their descendants scroll. Changing the current place keeps its root visible without reordering the tree.

An entry with `items` starts open for a current descendant at any depth, including on the server; `open: true` also starts it open without one, for folds a person works in every day. A manual close lasts through model refreshes until another descendant becomes current, while unrelated folds keep their visit state.

Set an entry's `hint` to a short explanation under its label, including on a folding entry. The quiet meta text wraps in full and stays visible while the fold is closed; entries without a hint keep their usual height. The hint uses the full row width beneath counts and status marks. It hides with the sidebar and shows in the drawer. Assistive technology reads the hint as the entry's description through `aria-describedby`; `spokenLabel` still supplies only the entry's name, so leave the hint out of it.

### NavQuota

Show usage in the `quota` slot of `Nav`. Use the same unit for `value` and `of`, then include that unit in the visible text, as in `<NavQuota label="Storage" value={38} of={100} text="38 of 100 GB" />`.

<Props of="NavQuota" />

### Tabs

Views of one thing; a menu tab at the end holds the views without a tab of their own.

A tab that leads to another page can use `endIcon: "arrow-up-right", iconLabel: "opens another page"`: a trailing symbol in the label's colour with extra accessible words, also under More; without `iconLabel` the symbol is decorative, and `href` alone adds nothing.

Places a record leads to, such as its customer or its source, go in `links`, after the views: `Overview · History | Customer ↗ · Source ↗`. One quiet line stands before the first link, with the tabs' 24 px on each side. Without room the links hide first, whole tab by whole tab, and More parts them from hidden views with a line too.

<Props of="Tabs Tab" />

### StatusRow

Under the head while the column scrolls: the one statement, key figures, the keys of the column and filters.

<Props of="StatusRow StatusFact StatusShortcut" />

## Not in v2 yet

- A `false` child of `Pane.Split` still gets a line of its own. Render a pane that is not there as `undefined` (`open && <Pane … />` with `open` undefined), never `false` ([#4147](https://github.com/k2b-dev/cloud/issues/4147)).
- In a `StatusRow` of a 400 px column, a second fact runs into the filter button. Keep one fact there; the lead says the main thing ([#4149](https://github.com/k2b-dev/cloud/issues/4149)).

Until they are fixed, use the nearest part and write `// k2b-ui gap: …` at that place.

## Do and don't

### Do

- Put the app's places in `Nav` and its views in `Tabs`. Use `Nav primary` to create an entry. If several lists share a sidebar, place the create button at the end of the list pane's title row with `floats` (see "No head without a reason"). An open record has one tinted primary button in its header with `floats`. Pass the current action to `Workspace primary` for the phone.
- Render the detail only while the address names an entry, and give its `back` the list's address.
- Declare `detail` on the workspace when a detail opens beside the list. While nothing is open, the workspace shows "Nichts ausgewählt" in that place by itself ([Nothing selected](/en/ui/v2/states-and-notices)); pass no `detailEmpty` text or icon. `detailEmpty` may carry a `hero`: a picture of the place as a whole, such as a [`Heat`](/en/ui/v2/content) of the mails received per day with a line that sums it up. With `detailEmpty={{ widen: true }}` nothing stands there: while nothing is open, the list takes the free width and its rows of three lines stand on one line of 44 px, like a table (a mailbox). When an entry opens, the list takes its own width again. The sidebar does not move, and the phone does not change.
- Give a long list a `scrollKey`, so back and forward return to where it was.
- When the stacked panes scroll together on a phone, give `Pane.Split` its own `scrollKey`.
  Use a different key for each view. Changing it starts the stack at the top.
  Back and Forward restore the saved position for that entry.

### Don't

- Put views or filters in the sidebar: a tag filters, it is no place.
- Open an entry with `onClick` when it has an address.
- Give the open entry a second way back on the phone.
- Add padding, gaps or lines of your own; the panes own them.

## Next

[Dialogs and overlays](/en/ui/v2/dialogs-and-overlays)
