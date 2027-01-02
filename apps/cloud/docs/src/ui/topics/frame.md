---
thumbnail: frame
---

# Frame

The working surface of an app: its places in the sidebar, its views and the one main action in the head, and the columns below. Every v2 screen is one `Workspace`; everything else stands in its slots.

## The frame of an app

Open orders of a workshop: the sidebar holds the app's places, the head holds the views as tabs and "New order", the list has its status row, and the open order stands beside it. What is open is in the address, so reload and back show the same. Switch the state: with nothing open, the detail's place says so, and nothing moves when an order opens.

<Example recipe="frame" height="560" default="Open" />

## Narrow the sidebar to its rail

The sidebar never leaves the page on a wide screen. Its seam moves its width down to its minimum. With `collapsible={navRail}` on the `Workspace` (off by default; `navRail` brings the code of the rail along) the seam goes one step further: dragged below half the minimum it snaps to a rail of symbols, 56 px wide, and dragged out again it opens the sidebar at least at its minimum. No button does it. The seam is a separator in the Tab order, named "Sidebar: drag or press Enter for the icon rail": the arrows move it, the arrow past the minimum narrows the sidebar and the other arrow opens it, Enter does both, and Mod+Alt+S does the same from anywhere. A focus on something the rail does not show goes to the seam. Cloud keeps the state in the app's workspace cookie, so the next page comes with its rail from the server; the page's `WorkspaceLayout` names that cookie (`sidebarCookie`), so a change counts at once, also one made before the frame has loaded, and changes nothing else in it.

The rail keeps the sidebar's ground and lines. The app's mark stands on top, then the main action and the search, then the places, each in a cell of 44 px. A symbol shows its name and count beside it under the pointer and with the keyboard's focus. A count is a small mark. A thin line parts the groups. A fold opens as a menu to the side. The open place, or the fold that holds it, carries the app's tint. The actions of entries and groups are in the open sidebar.

Pass `navRail` only where the symbols tell the places apart. It has no effect while the `Nav` holds something without a symbol: a fold, a `primary` or one of the `actions` without an `icon`, a `tree`, a `list` of the app's own rows, a `switcher`, or a `search` field. A `quota` shows in the open sidebar only. The menu of a fold needs the `Workspace` in an island.

## Narrow window and phone

The workspace decides from its own width, on the server's page too, so nothing jumps when the page comes alive. Switch the example to 1024 and 390 px to see each. On the phone, stacked panes use the full width of their split even when a pane’s fixed or minimum desktop width exceeds it.

- **Narrow window:** where the sidebar at its default width does not fit beside every column at its minimum, it becomes a drawer behind a button at the start of the head, or stands as its rail with `collapsible={navRail}`. A workspace without a head draws no row for that button: it stands at the start of the first column's head or status row, which moves its content past it. A declared `detail` counts also while it is closed, so the sidebar does not jump when an entry opens.
- **Context column:** in a split of one main column and a `Pane side` after it, the context stands beside only where the split holds both at their default widths. The split asks its own width, so a host's rail or the sidebar beside it counts. Write both columns in a `Pane.Split`: without one, `side` does nothing, the context column stands under the main column at every width and leaves it a sliver. With less it gives way to the end of the main column at its full width, and the split scrolls in one piece: the main column is never squeezed, and nothing hides. `side={{ from: 1400 }}` asks for a large screen (a table that needs its room). It needs no room of the workspace, so the sidebar never becomes a drawer for it. A list, its reader and an info column stay beside each other as before. Put `side` on the inner column only: an outer `Pane detail` with `side` becomes the list's context column and moves under the list. A split with no measuring place above it (in a dialog, a sidebar, outside a `Workspace`) never gives way.
- **Context column as a drawer:** a context column that does not belong under a long list, such as the figures beside a list of receipts, gives way to a `Button opensSide` in the main column's head or status row. While the split stacks the column, the column is not there and the button is. The button opens the column as a drawer from the end of the window, as wide as the column, and on the phone as a sheet. The same head, tabs, search, status, content and foot move into the overlay together. Its close button, Escape, a press outside or a split with room for the column again closes it. A bar that has no room for the button keeps it in its "…" menu: the column opens from there as well, stays open when the bar moves the button meanwhile, and hands the focus back to the "…". To close after a successful choice, call `closeSide(event.currentTarget)` from the row or pass a ref inside the side pane. A ref to the main pane has no effect. The field values and scroll position survive the move. A visible column stays open. Beside, the button is not there. The stylesheet decides from the split's own room, so the server's page and the live page show the same. What stands in the split can read how it stands: wrapped, the split sets `--k2-stacked: 1` (on the phone every split does).
- **A split inside a column:** a column whose content is a split (a list of folders beside the files) asks the workspace for what the panes of that split need beside each other, so the sidebar becomes a drawer before the split runs past the window. Where the split still cannot hold every pane at its minimum (a pane without a width at 400 px) with the lines between them, also from 1024 px on, its panes stand one under the other at the full width and the split scrolls in one piece: the split asks its own width, not the window's. A split that holds a detail, and one in a dialog, keep their panes beside each other. A detail in it counts through the workspace's `detail`, open or closed (Files: `detail={320}`), so the sidebar does not jump when it opens. What stands in a dialog or a popover asks the workspace behind it for no room. Where the split is all the column holds, such as a record's document beside its facts under the record's head, each of its columns scrolls on its own from 1024 px: the head and the other column stay where they are. A `scrollKey` for its place goes on the pane inside the split; one on the column around it keeps the phone's page. With anything else in the column (cells before the split, a head that scrolls away, a foot) the column scrolls in one piece, and on the phone the page scrolls as one.
- **Across list and detail:** `top` holds what belongs to the page as a whole, such as the last sync of a mirror and its exceptions. It stands under the head and spans every column, so it keeps its place and its width when an entry opens beside the list; a line parts it from the columns. On the phone it scrolls away with the list and gives way while an open entry is the page.
- **A detail that grows:** the same part inside a `Pane detail`, under its one head: what it is on the left, who and what happened in a `Pane side` on the right. From a window of ~1680 px beside a list of 640 px it stands in two columns, below that in reading order.
- **Phone (below 1024 px):** the sidebar leaves, and every head action stays (`keep` is deprecated and changes nothing). The main action floats at the bottom right from `Workspace primary`, except on a page that shows a pane's foot marked `footFixed`: the form's buttons stand fixed at the bottom there, and they are the page's main action. The floating action's twin in the head or in a status row carries `floats` and leaves there. A floating action with `items` opens them as a menu and ends in a menu's chevron, as its twin does. In a record's head (`RecordHead`) it leaves only where the workspace shows the floating button: an open entry whose workspace has no `primary` keeps its main action in its head. A twin that holds the focus as the page narrows to the phone hands it to the head's "…". A head gives way only when it holds nothing but where the page stands: its path, its search and that twin. Any other control, such as a menu "…", keeps the head at its height. The list is the page; an open entry is a page of its own.
- **Standalone phone navigation:** a workspace with a sidebar supplies its menu button beside the location and views in one 44 px head, already at its final height in the server render. Put the location and `Tabs` in an `Inline` in `Bar start`: the active view's mark sits on the head's line, with 16 px between the location and first view on the phone (12 px on the desktop). It opens the same sidebar in a navigation sheet. Escape, a swipe or choosing an entry closes the sheet; its search, folds and scroll state stay. A host that already supplies a phone bar marks the v2 scope with `data-k2-host-search`, `data-k2-host-menu` or `data-k2-host-navigation`, as Cloud does, to keep one menu button, including inside nested `k2-ui` scopes. Use `data-k2-host-navigation` when the host offers neither search nor a page menu.
- **Wide lists** can show three-line rows on one line beside an open detail. Pass `onTabularChange={setTabular}` to the list `Pane`. The pane uses table rows at a desktop column width of 768 px, including before hydration. Leave the signal undefined until the first measurement. Render both search placements initially and use a container query to show the table search at that width. The first measurement tells the app which field to keep. With `width={{ min: 320, default: 432, wide: "table" }}`, a list beside a detail starts at 41% of the viewport when the split has at least 1400 px. The list stays between 768 and 1100 px until you move the grip. Enter restores the responsive default.
- **Default preview:** `Pane detail detailDefault` shows an automatic selection beside the list on wide screens. On the phone the list stays visible and the preview stays hidden; remove `detailDefault` when the address names an explicit selection.
- **One way back:** on the phone, the open entry's `Pane back` is the one way back to the list, with the list's address as `href`. Mark the close × of its head `Button closes`: it gives way there, so there are never two.
- **Details as a sheet:** a detail that belongs to what stays beside it, such as a note's details, takes `phone="sheet"`: on the phone it opens as a sheet over the note instead of a page of its own. The note stays in sight behind it, dimmed, with its head; the sheet starts 14 px below the top with a grip and scrolls inside. A swipe down, a tap on the dimmed note, Escape and its head's × (`closes`, which stays here) all take its `back`, and while it is open the focus stays inside. It is a sheet from the server's first picture, so nothing moves when the page wakes; on a wide screen it is the detail beside as before.
- **Narrow head:** below 600 px a head control with a symbol keeps only the symbol; its words stay its name. A menu keeps its chevron.
- **The bar names the page:** a pane with `back` and no `head` of its own, such as an editor whose name stood in the workspace's head, shows its `label` after the way back on the phone: "‹ Workshop  Notes.md". The way back takes at most half the bar and is cut first; its whole name stays its hint.

## Keep dragged widths on reload

Use `Pane.Split persist` for pane widths. For table columns, use [`createTableLayout`](/en/ui/v2/lists-and-tables#table). Read the request cookie on the server with `readWidthCookie(cookieHeader, key)` from `@k2b/ui/v2`. Pass `{ key, widths, max }` to `persist` on both the server and the island; pass only the decoded widths to the browser. The server already renders the retained widths, and hydration never reads a newer browser cookie to change them. A server-only workspace uses `attachWorkspaces()` to make its grips live and writes the same cookie.

The workspace and the split can stay on the server while each column is an island of its own. Every line then moves as in a split inside one island, and a column keeps its width when its island draws it again. A line shows its grip only while a column beside it can move: a column that loads first or comes from a `.client.tsx` brings the grip with it. Prefer an island over a `.client.tsx` for a column, because the server cannot count a column that it does not draw. Give each such `Pane` its own `persistIndex`, and the `Pane.Split` around them the `persist`.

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
- A head row never carries only actions. The workspace's `head` and the list pane's title row are different places: a `Bar` without `start` in the workspace's `head` takes a row of its own for a "+" and leaves the top left empty. Where the action belongs to one list and cannot be `Nav primary` (a sidebar shared by many lists, such as the admin's), put it in that list pane's `head`, beside its `status`: it then ends the title row ("Synced 09:42 … +"), and its twin of `Workspace primary` carries `floats`. A pane without a status gives its head a `start` that names what is open.
- "+ Filter" follows the same rule in a pane without `above`: a `FilterBar` with nothing set beside the list's `StatusRow` ends that row, before the pane head's action ("Synced 09:42 … + Filter Retention"); set filters take a row under it.
- `measureV2Layout` reports a head row of actions alone, a head row with nothing in sight (its one action floats away on the phone), and "+ Filter" in a row of its own above the status row.

## Tabs or path?

### Tabs

- Views of the same thing: "Open", "This week", "Done", or the areas of a record.
- They stand in the head `Bar start` beside the actions, or as the `head` of a `Pane`.
- A tab without room hides whole and joins the menu tab ("More"); its focus moves to the menu tab, never to the page.
- The open tab stays on the line; it moves up beside the tabs that leave it room. Only where not even it has room does the menu tab stand for it.
- The page the server sends is the page the browser keeps: before the browser first paints, `foldScript` folds every head as the live page does, its tabs into the menu tab and its buttons and people into "…", and turns every way of `Steps` whose words do not fit across down, so nothing in a head or a way moves when the page comes alive. A way on a page that never comes alive keeps folding for a new width, since it needs no script to run down. Until then it folds again for a new width or a font that arrives late. Cloud puts `foldScript` in the head of every page; a page outside Cloud adds `<script>${foldScript}</script>` to its `<head>` itself. Each `Workspace` sends one line that calls it; without the script that line does nothing and the heads fold once the page is alive. A head of a page that never comes alive stays unfolded; on a wide screen the tabs before its open tab narrow first, so the open tab stays whole. A focus that a reader put in a head before the page came alive stays there.
- The 2 px line uses the app's readable ink in each theme, including on the menu tab that stands for the open tab; without an app colour it keeps the default blue.

### Path

- Where a sub-page stands: "Warehouse › Hall 1"; the last item is the page itself.
- It stands in the head `Bar start` instead of tabs, and takes the room the actions leave; the actions keep their words.
- Without room the places before the page shorten first, each down to its own width or 12 characters; the page itself shortens last, with "…".
- When the places do not fit even at that least, they go into a "…" that opens them as a menu: first the ones between the first place and the parent (from four places on), then all of them. The server sends every place, shortened; only a path without room even so folds, once, in the browser.
- On the phone the shell's bar can name the page. A standalone workspace with a sidebar keeps its path beside the menu button.
- In an `Inline` with a chip after it (a folder's sharing) the path behaves the same; on the phone it gives way there too while the chip stays.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Workspace

Every screen of an app is one `Workspace`. It places the sidebar, the head and the columns, and it handles the narrow window and the phone.

- Put a [Nav](/en/ui/v2/frame/nav) in `sidebar`. Leave `sidebar` out on a page with a single place.
- Put one [Pane](/en/ui/v2/frame/pane), or a [Pane.Split](/en/ui/v2/lists-and-tables/pane-split) with several, inside it as children.
- Use `head` only for something the sidebar does not already say, such as [Tabs](/en/ui/v2/frame/tabs) or a [Path](/en/ui/v2/frame/path). A head that repeats the name of the open place is one row too many.
- Pass the main action to `primary` and to the `primary` of the `Nav`. On the phone the sidebar is hidden and this button floats at the bottom.

Set `detail` when an entry opens beside a list. The workspace then keeps the room free, and nothing moves when the entry opens.

#### Details

- **Columns.** Write the panes inside the `Workspace`. A pane created earlier and kept in a variable is not counted, so the sidebar cannot know how much room the columns need.
- **Narrow window.** When the sidebar no longer fits beside the columns, it becomes a drawer behind a button at the start of the head. Below 1024 px the phone layout applies.
- **Rail.** With `collapsible={navRail}`, people can narrow the sidebar to its icons: by dragging its edge, with Enter on that edge, or with Mod+Alt+S. It needs an icon on every action and folding entry, and it does not work with a `tree`, `list`, `switcher` or `search` in the `Nav`. Import `navRail` from `@k2b/ui/v2`.
- **Nothing open.** Render the detail only while something is open. In its place the workspace shows “Nothing selected” in the language of the page, so leave out `detailEmpty` unless you need something else there. With `detailEmpty={{ widen: true }}` the list takes the free width instead.
- **Handlers.** `primary` with `onClick` or `items` needs the workspace in an island. An `href` also works on a page without one.
- **Own colour.** `accent={pageAccent("#0f766e")}` replaces the app's colour with one from your data, such as the colour of a team. It has to be a hex colour (`#rgb` or `#rrggbb`); anything else keeps the app's colour. Text and buttons stay readable by themselves. Dialogs and menus keep the app's colour. For an `Avatar` or a `Mark` in the accent, pass `color: "var(--k2-app-text)"`.

<Props of="Workspace" />

### WorkspaceLayout

Cloud apps do not need this component: `Layout ui="v2"` renders it for you. Use it in an application without Cloud when the sidebar can narrow to its rail and should stay that way on the next page.

Wrap the page in it on the server and pass what you saved. The first picture then already has the right sidebar.

#### Details

Name your cookie in `sidebarCookie` and the browser keeps every change in it. The cookie holds JSON; only its `sidebarCollapsed` changes. Read it on the server:

```tsx
<WorkspaceLayout sidebarCollapsed={saved.sidebarCollapsed} sidebarCookie="shop_workspace">
  <OrdersPage />
</WorkspaceLayout>
```

Without `sidebarCookie`, listen with `onSidebarCollapsedChange` of `attachWorkspace` and save the change yourself. A `sidebarCollapsed` set directly on a `Workspace` takes precedence over this one.

<Props of="WorkspaceLayout" />

### Pane

A pane is one column of the page. It scrolls on its own and adds no padding: lists, tables and sections bring their own.

- `head` holds a [Bar](/en/ui/v2/frame/bar) or [Tabs](/en/ui/v2/frame/tabs), `status` a [StatusRow](/en/ui/v2/frame/status-row). Both stay in view while the content scrolls.
- `status` also holds the [FilterBar](/en/ui/v2/filter-sort-group/filter-bar) of a list. The pane draws it directly above the list.
- `above` holds what stands above the filters: [Pending](/en/ui/v2/lists-and-tables/pending), a notice, figures or a chart. [The search above its table](/en/ui/v2/filter-sort-group#the-search-above-its-table) says in which order they stand and what stays in view.
- `foot` holds the buttons that end a form, the main one last.
- Several columns stand in a [Pane.Split](/en/ui/v2/lists-and-tables/pane-split). Only there does `width` have an effect.
- `detail` marks the open entry of a list. Give it a `back`: on the phone it is a page of its own and needs a way back.

Give every pane a `label`. It names the column for screen readers and its drag handle.

#### Details

- **Open entry.** Render a `detail` pane only while something is open, and keep what is open in the address. The close button in its head takes `closes`: it disappears on the phone, where `back` takes over. With `wideBack` the way back also shows on a wide screen.
- **Head and list tools.** Give the head of a list to the pane, not to the workspace, when the pane has a `status`. Head and status then share one row where there is room.
- **Context column.** `side` marks a second column with facts about the first. Without enough room it moves below the main column, or behind a `Button opensSide` when you add one. It works only in a `Pane.Split` with exactly one main column before it.
- **Form on the phone.** With `footFixed` the buttons stay at the bottom of the screen and replace the floating main action. Mark one foot per page.
- **Note at the end.** A quiet `Text` in `foot` without `footFixed` wraps below the content. To put a status and a limit below a table, pass one `Bar` with `start` and `end`. It sits at the bottom of a short pane and follows the last row of a long table.
- **Scroll position.** A `scrollKey` such as `"orders-list"` brings the column back to where it was after Back and Forward.
- **Printing.** `print` marks the one pane the page prints. The page around it, buttons and fields are left out. Folded content does not print: open it on `beforeprint`. A `VirtualFeed` prints only the rows it has rendered ([#4620](https://github.com/k2b-dev/cloud/issues/4620)).
- **Not for the phone.** `wideOnly` replaces the content on the phone with a sentence, for a task that needs a computer. Pass an object to add a `title` and an `action` that leads elsewhere.

<Props of="Pane" />

### Seam

You rarely need a `Seam`. A [Pane.Split](/en/ui/v2/lists-and-tables/pane-split) already has a divider between its panes. Use a `Seam` only between two columns you lay out yourself, inside a `Canvas`.

The `Seam` does not resize anything. It reports the new width, and you give that width to the column.

#### Details

- **Layout.** Put it directly between the two columns, as a child of the same grid or flex row. Reserve 1 px for it.
- **Which column.** `value` is the width of the column before it. With `after` it is the width of the column behind it, such as a preview at the end.
- **Keyboard.** The arrow keys move it by 8 px, with Shift by 64 px. Home and End go to the narrowest and the widest. Enter or a double-click calls `onChange` with `reset`.
- **Limits.** `max` receives the row element, so the limit can follow the window. `reset` is limited by it too.
- **Phone.** The handle is hidden below 1024 px. Switch to a single column when both no longer fit.

```tsx
const [width, setWidth] = createSignal(360);

<div style={{ display: "grid", "grid-template-columns": `minmax(0, 1fr) 1px ${width()}px` }}>
  <Editor />
  <Seam
    label="Preview width"
    after
    value={width()}
    onChange={setWidth}
    min={240}
    reset={360}
    max={(row) => row.clientWidth * 0.6}
  />
  <Preview />
</div>;
```

<Props of="Seam" />

### Board

Use a board for an overview each person arranges, such as the widgets of a start page. For the key statements of a record use [Cells](/en/ui/v2/record-and-detail/cells) or sections in a `Pane`.

Put it directly in a `Pane`. `tiles` says what stands on the board and in which order, and the child function returns the content of one tile: a `List`, `Facts`, `Text`, or `Loading`, `Failed` and `Empty`.

The board does not store the order. Without your handlers in `arrange`, nothing changes.

#### Details

- **Arranging.** Pass `arrange` while the board is being arranged and leave it out otherwise. Every tile then shows its tools, and its content cannot be used. A long press on a tile calls `onArrange`, so you can start it there; offer a button as well.
- **Saving.** `onOrder` passes all IDs in the new order, `onSize` and `onRemove` the one that changed. Set `disabled` while you save.
- **Sizes.** `small` takes one column, `medium` two, `large` two columns and two rows. Limit the choice of a tile with `sizes`. One row fits three lines of a `List`; longer content scrolls inside the tile.
- **Columns.** The board has four columns from about 960 px and two below. On the phone, medium and large tiles take the full width.
- **Keyboard.** While arranging, Space lifts a tile, the arrow keys move it, Space drops it and Escape puts it back. Delete removes it.
- **Choosing a size elsewhere.** `BoardSizes` is the same choice of S, M and L for a list of tiles people can add.

<Props of="Board BoardTile BoardArrange BoardSizes" />

### Bar

Use a bar for a row with something at its start and something at its end: usually a title and the actions for it. It belongs in the `head` of a [Workspace](/en/ui/v2/frame/workspace) or a [Pane](/en/ui/v2/frame/pane), or in the `status` of a pane.

- `start`: a `Text type="lead"`, [Tabs](/en/ui/v2/frame/tabs) or a [Path](/en/ui/v2/frame/path).
- `end`: buttons, a [HeadSearch](/en/ui/v2/frame/head-search) or a menu. Put the main action last, and a close button after it.

For one statement about a whole list, use a [StatusRow](/en/ui/v2/frame/status-row).

You do not have to plan for narrow windows: buttons without room move into a “…” menu.

#### Details

- **What moves.** Buttons go into the menu from the end, in their order. The primary action, a button with `closes`, a menu and a search always stay. The title is shortened only when nothing else can move.
- **One menu.** If `end` already has a `Menu` without words or an icon of its own, the buttons join that menu. Create `end` inside the `Bar`, not in an island of its own, or this cannot work.
- **Icons.** Give the buttons an `icon`. In a narrow head they keep only the icon, and the words become their name.
- **Title and tabs.** Put `Text type="lead"` and `Tabs` together in `start`. In a narrow pane the tabs move to a second line.

<Props of="Bar" />

### Path

Use a path for a page inside other pages, such as a folder in a folder. It stands in the `start` of a [Bar](/en/ui/v2/frame/bar), in place of a title or tabs.

Give every place above the page an `href`. The last item is the page itself; it is never a link. For views of the same thing use [Tabs](/en/ui/v2/frame/tabs).

#### Details

- **Little room.** The places are shortened first and then move into a “…” menu. The current page is shortened last.
- **Phone.** A `Workspace` with a sidebar keeps the path beside its menu button. Without a sidebar, and in a Cloud app, the path is hidden on the phone, because the bar above already names the page.
- **State after the path.** Put the `Path` and a `Chip` together in an `Inline`.

<Props of="Path" />

### HeadSearch

Use it to search what the page shows. It is an icon in the head until someone clicks it or presses `/`, and it stays open while it holds text.

Put it in the `end` of the [Bar](/en/ui/v2/frame/bar) in a head. In other places use an [Input](/en/ui/v2/forms-and-input/input) with `type="search"`, and for a search across the whole app the search of the platform.

It only holds the text. Filter the rows in `onInput`, and show an `Empty` when nothing matches.

#### Details

- **Name.** `label` is the name, the placeholder and the hint in one, such as “Search people”.
- **Keyboard.** `/` opens the first visible search in a head or a filter bar, but not while someone types in a field or a dialog is open. Escape leaves the field and keeps the text. To clear it instead, handle Escape in `onKeyDown` and call `preventDefault()`.
- **Filter.** A `Menu` in its `end` stands inside the field. The field is then always open, not only an icon. Without a filter pass `undefined`, because `false` keeps the field open too.

<Props of="HeadSearch" />

### Nav

`Nav` is the sidebar of an app. Pass it to the `sidebar` of a [Workspace](/en/ui/v2/frame/workspace).

- An entry is a place with an address of its own. Views of one place are [Tabs](/en/ui/v2/frame/tabs), and filters belong above the list.
- Give entries an `href` and mark the open one with `current`. Add `onNavigate` to open the page without a reload.
- `primary` is the one action people start with, such as “New message”. Pass the same action to `Workspace primary` for the phone.

#### Details

- **Folding entries.** An entry with `items` folds. It starts open when it holds the current page or when you set `open`. If someone closes it, it stays closed until another page inside it opens.
- **Trees.** For folders in many levels use `tree: navTree({ label, items, current })` in place of the group's `items`. `load` fetches the children of a folder when it opens. `stickyRoots: true` keeps the top folder in view while its content scrolls.
- **Switcher.** When people work in one container at a time, such as a mailbox, put a `Menu switches` in `switcher`.
- **Own rows.** `list` takes a `List` after the groups, such as the conversations of a chat. With `phone="page"` it is the page people see on the phone; otherwise the whole sidebar is behind the menu button.
- **Explanations.** `hint` shows a short text under the entry. Screen readers read it as a description, so do not repeat it in `spokenLabel`.
- **Actions.** `menu` on an entry adds a “…” that shows on hover and focus. `action` on a group is one button, or a menu when you pass `items`.
- **Counts.** Pass numbers, not text: they are written in the language of the page. An entry can also show a `dot` for something new, a problem or running work.

<Props of="Nav NavGroup NavItem" />

### NavQuota

Use it in the `quota` of a [Nav](/en/ui/v2/frame/nav) to show how much of a limit is used, such as storage or seats of a plan.

`value` and `of` need the same unit. `text` is what people read, so write the unit there: “38 of 100 GB”.

The bar turns amber at 75 % and red at 90 %. It is hidden while the sidebar is narrowed to its icons.

<Props of="NavQuota" />

### Tabs

Use tabs for views of the same thing: the open and finished orders of one list, or the areas of one customer. They stand in the `start` of a [Bar](/en/ui/v2/frame/bar) or as the `head` of a [Pane](/en/ui/v2/frame/pane). For the areas of an open entry, put them in the `status` of its pane, under the head with its name.

- Different places of the app belong in the [Nav](/en/ui/v2/frame/nav).
- To choose a value, such as day, week or month, use a [SegmentedControl](/en/ui/v2/forms-and-input/segmented-control).

Tabs do not switch anything on their own. You set `current` and render the view. Give each tab an `href`, so a reload shows the same view.

#### Details

- **Little room.** Tabs that do not fit move into a “More” menu. The current one stays visible.
- **Own menu.** A last tab with `menu` holds views you want to keep out of the row. Tabs without room join it. Its `count` grows with them when it is a number or a text such as `"+8"`.
- **Related pages.** Pages a record leads to, such as its customer, go in `links`. They stand after a line. Give each an `href`, `endIcon: "arrow-up-right"` and an `iconLabel` such as “opens another page” for screen readers.
- **First paint.** Cloud pages fold the tabs before the page shows. Outside Cloud, add `<script>${foldScript}</script>` to the `<head>` for the same result.

<Props of="Tabs Tab" />

### StatusRow

Use it as the `status` of a [Pane](/en/ui/v2/frame/pane), above a list or a table. It says one thing that is true for the whole list and offers its filters. The number of entries [belongs on the tab or in the sidebar](/en/ui/v2/rules#numbers).

- `lead` is the one statement that always stays, such as “Synced 09:42”. Keep it short.
- `facts` add to it, such as the time of the next sync. They disappear when there is no room.
- `filters` are buttons with an `icon`. On a narrow screen only the icon stays.

For a title with actions use a [Bar](/en/ui/v2/frame/bar). For filters people combine use a [FilterBar](/en/ui/v2/filter-sort-group/filter-bar).

#### Details

- **Exceptions.** Put a `Chip` in `marks` for something that needs attention, such as “1 overdue”. No buttons or links there: a chip without room is hidden but could still receive the focus.
- **State.** `status` adds a sign before the statement. The words have to say it too. A statement with a `status` cannot be a link.
- **Refreshing.** Pass `loading` as `true` or `false` if the list can refresh, so its place is reserved and nothing moves.
- **Selection.** With `selection` the row shows the count, the actions for the chosen rows and the way out. Most lists use a [SelectionBar](/en/ui/v2/actions-and-menus/selection-bar) at the bottom instead.
- **Keyboard hints.** `shortcuts` names the keys of the list, with `menuKeys("arrowup")` for each key. Touch screens do not show them.

<Props of="StatusRow StatusFact StatusShortcut" />

## Not in v2 yet

Nothing is known to be missing for the frame. If a page needs something these parts cannot show, use the nearest part and write `// k2b-ui gap: …` at that place.

## Do and don't

### Do

- Put the app's places in `Nav` and its views in `Tabs`. Use `Nav primary` to create an entry. If several lists share a sidebar, place the create button at the end of the list pane's title row with `floats` (see "No head without a reason"). An open record has one tinted primary button in its header with `floats`. Pass the current action to `Workspace primary` for the phone.
- Render the detail only while the address names an entry, and give its `back` the list's address.
- Declare `detail` on the workspace when a detail opens beside the list. While nothing is open, the workspace shows "Nothing selected" in that place by itself ([Nothing selected](/en/ui/v2/states-and-notices)); pass no `detailEmpty` text or icon. `detailEmpty` may carry a `hero`: a picture of the place as a whole, such as a [`Heat`](/en/ui/v2/content) of the mails received per day with a line that sums it up. With `detailEmpty={{ widen: true }}` nothing stands there: while nothing is open, the list takes the free width and its rows of three lines stand on one line of 44 px, like a table (a mailbox). When an entry opens, the list takes its own width again. The sidebar does not move, and the phone does not change.
- Give a long list a `scrollKey` so Back and Forward restore the saved position. If the panes scroll together on a phone, set `scrollKey` on `Pane.Split` with a different value for each view. A new key starts the stack at the top.

### Don't

- Put views or filters in the sidebar: a tag filters, it is no place.
- Open an entry with `onClick` when it has an address.
- Give the open entry a second way back on the phone.
- Add padding, gaps or lines of your own; the panes own them.

## Next

[Dialogs and overlays](/en/ui/v2/dialogs-and-overlays)
