# Primitives and components of @k2b/ui/v2

This guide covers common combinations. Installed public types define the
complete API. The outline reads rendered `data-k2-part` markers. Some
exports provide context, compose other parts or use another marker name.
See [screen rules](rules.md#before-building-a-screen) for styling limits.

Shared types include `Action = { label, icon?, href?,
onNavigate?, onClick?, meta?, forward?, disabled?, reason?, busy?, danger?, items? }` (`items`: further choices, such as
"Later" with its times: the action is then a menu button, and a submenu where a bar folds it into
its "…"; `reason`, with `disabled`: why it cannot be taken now, as `Button reason`; an action with `items` shows no
reason, it is only dimmed), `Width = { min, default }` (px), `Status =
"ok" | "warn" | "bad"`, `Person = { name, initials?, color?, image? }` (`image` is the address of a picture). Icons are
Tabler names without `ti-` (`plus`, `package`).

`Action busy` uses the shared Button's busy state for Notice actions and
primary, Row actions, StatusRow deeds, `Section.actions`,
`Group.actions`, `Group.menu` and other actions rendered as buttons. Keep the label and icon unchanged while it runs: the
button keeps its dimensions, name and focus, says `aria-busy="true"`, and
takes no second press without becoming natively disabled. Reduced motion
leaves the progress sign still. An action folded into a bar's menu is
unavailable while its button is busy; the folded entry shows no spinner.
`busy` is not supported on an action with `items` (also in a head) or
`Section.more`. Menu entries
use their existing returned-Promise progress, rather than `Action.busy`.
For `Failed.onRetry` and retained content see [failed loads](data.md#failed-loads).

`Action danger` is for what deletes, removes, revokes or discards something,
also when a trash can bring it back: red as `Button danger` wherever the
action becomes a button (`Row action`, `Section.actions`, `Field action`,
Notice `actions` and `deeds`, StatusRow `selection`, Empty), and a red entry
in the "…" of a bar that folded it. The box stays the same, so an action may turn red
later (`danger: !done`). Ask with `Dialog.confirm` first. An action with
`items` stays plain: each entry says it for itself. A `DangerZone` is red by its
place. A quiet `Button` with a bin or a removing × takes `danger` as well; closing, a
filter's reset, a chip's × and "Discard" beside Save stay quiet. The `confirm-danger`
check finds an action or a button without it.

**Links that open in place.** An enabled link keeps its real `href`
before hydration. A disabled link can remain an anchor without an address.
For an enabled link, a modifier opens a new tab. Beside
it, `onNavigate` (type `OnNavigate`, the `LinkNavigateEvent` of
`@k2b/ssr/nav`) opens the page in place on a plain click or Enter; the
handler moves history with `push` or `replaceWith`, or loads the page with
`fallback`. It exists on `Row`, `Tabs` and `Nav` items, `Action` (so on
`Workspace primary` and every action as data), `Button`, `Chip` and the
`open` target of a `Table`. Never use `onClick` for what has an address.

## Frame

Write your own hover paint inside `@media (hover: hover) and (pointer: fine)`:
a touch browser keeps `:hover` on what was tapped last, so the part would look
chosen. Keep focus, press and a chosen state outside of it.

### Workspace

For a dedicated touch screen set `touch` on the Workspace. It keeps large targets at
every width, even with a trackpad. Pass `touch={{ menu, back }}` for bottom-left
navigation. Both are optional actions. Use `primary` for the action at bottom right
and put `SelectionBar` after the list in its Pane. The selection takes the action's
place. Touch actions share a subtle fill. Keyboard commands still work with
an attached keyboard, but the touch workspace hides the shortcut hints.
A root menu can open a searchable Dialog. The app supplies its destinations.
Mount the menu and row dialogs inside that Pane so the live selection count
and the active dialog share a scroll region.

Use a regular List with `Row select={{ mode: "row", selected, onChange }}` to let
the checkbox cover the row. Put a named `Button icon="chevron-right"` in `end`
for details. A button, a menu or a link in the row keeps its own press, and every
other place of the row chooses it. What is seen of a control always belongs to
that control. Its area is 40 px wide and high where nothing stands beside it, and
less where another control leaves less room: two controls right above each other
share the height of the row, so put a second one in `end`. A press on a disabled
button does nothing. A listbox option cannot
contain another control. Keep the selection
in `createCollectionSelection({ checklist: true, ids })`. The presentation alone
never changes what a press does.

The working surface of an app: one per screen.

- `sidebar` (usually `Nav`), `sidebarWidth` (default 200–248), `sidebarLabel`
  (name of its grip).
- `head`: a `Bar` across the main column (56 px; a standalone phone
  navigation row with a sidebar is 44 px).
- `top`: the page as a whole across every column, under the head and
  above a list and its open detail alike (a mirror's last sync
  and its exceptions; a `Band` or a port's `Canvas`). It keeps its place
  when a detail opens or closes; a line parts it from the columns. On the
  phone it scrolls away with the list and gives way while a detail is the
  page.
- `primary` floats at the bottom right on phones and at every width in a
  touch workspace. Follow [main actions](rules.md#before-building-a-screen).
  Use `items` for a menu. Mark the matching head control `floats`. A drawer
  puts creation beside its toggle. Give a disabled action a `reason`.
- children: a `Pane` or a `Pane.Split`, written as JSX inside the Workspace
  (a pane made before it, kept in a variable, is not counted).
- `plain`: no card around the content (no surface, edge or corners, no line
  under the head); for a page of tiles that are cards of their own, such as a
  start page's `Board`, on the page background (`Layout surface={false}` in
  Cloud).
- `accent={pageAccent(color)}`: the page's own colour from data (`#rrggbb`
  or `#rgb`), such as the colour a place chose for its visitor page;
  `pageAccent` is a part of its own, so a page without an accent loads none
  of its contrast work. It replaces the app's
  colour inside: the primary action, the open row's tint, `Text` and `Band`
  `tone="app"`, and `RangeBar`s without `stops` (quiet tone, the open row's
  bar in the ink). The tones are computed where the colour arrives, on the
  server too: the primary's words are white or near-black, whichever keeps
  4.5:1 (a colour where neither does is darkened until white does); as text
  the colour is darkened (light) or lightened (dark) until it keeps 4.5:1 on
  the surface and on its tint; bars keep 3:1, also on a chosen row's blue
  tint; a primary that would vanish on the surface (a pale yellow on white)
  gets an edge of its colour at 3:1. Focus rings and states keep
  their colours. Any other value leaves the app's colour. Dialogs and menus
  rendered outside the Workspace keep the app's colour. For an `Avatar` or
  `Mark` in the accent, pass `color: "var(--k2-app-text)"` (the accent's ink
  of the theme).
- `detail` (`true` or the detail's minimum, default 400) when a detail opens
  beside the columns. With rows but no selection, `Workspace` centres
  `preview` and “Nothing selected”. Say in `detailEmpty.text` what a person can choose.
  For no matches omit the detail pane
  and set `detailEmpty={{ widen: true }}`. The list takes its width and
  the divider disappears.
  `detailEmpty.hero` stands above that sentence: a picture of the place as
  a whole, such as a `Heat` with a line that sums it up. Pass no `text`.
- Narrow window: where the sidebar at its default does not fit beside every column
  at its minimum, it becomes a drawer with a button at the start of the head.
- Phone (< 1024 px): a standalone workspace with a sidebar shows its menu
  button beside the location and views in one 44 px head. It opens the
  sidebar in the existing navigation sheet; Escape, a swipe or picking an
  entry closes it. Search, folds and scroll keep their state. A host that
  supplies a phone bar marks the v2 scope with `data-k2-host-search`,
  `data-k2-host-menu` or `data-k2-host-navigation`, so workspaces inside it,
  including nested `k2-ui` scopes, add no second menu button. Use
  `data-k2-host-navigation` when the host offers neither search nor a page menu. The host hands these parts over
  under 64rem, where its bar shows, so the edge follows the browser's font size. It marks its own button for the
  navigation `data-k2-host-navigation-button`: an open drawer that closes as the bar takes over hands its focus
  there. The server already sends the
  sidebar room and trigger; the phone head has its final height before
  the browser attaches its behaviour.
  Put the location and `Tabs` in `Bar start` inside an `Inline`: the active
  view's mark meets the head's line. The location-to-view gap is 16 px on
  the phone, 12 px on the desktop, as in the starter's phone head.
  The sidebar column leaves, every head action stays; only the
  `floats` twin of `primary` leaves the head, and a deed marked `wideOnly`
  that the app keeps elsewhere there. In a head narrower than
  600 px, an action with a symbol and words keeps only its symbol (its
  words stay its name), a worded `Menu` with a symbol too, without its
  chevron.

### HeadSearch

Use `HeadSearch` for simple search in a head. For filtering results see
[list queries](list-queries.md). On phones the search stays as a symbol. A tap
  goes into the field, which opens over the head while it has the focus.
  With words, or with an `end`, it stays open at its width after the focus
  leaves; empty and without an `end`, it folds back to its symbol. A host that offers the
  page's search in a bar of its own (the Cloud shell's phone bar) marks the
  v2 scope with `data-k2-host-search`: the folded search then leaves the head
  to its tabs and the Tab key's order on the phone, and the host focuses the
  field from its bar (a head with a path opens it over the first row).

### WorkspaceLayout

This provider shares layout state with the frame. Use `sidebarCollapsed`
and `sidebarCookie` for the initial rail and persistence.

- In the browser: the frame is server markup, and one frame entry per page
  brings what it needs. `attachWorkspaces()` binds the drawer of the sidebar,
  the rail of its sidebar (`collapsible={navRail}`, off by default; no button: the
  sidebar's seam, dragged below half the sidebar's minimum, snaps to a rail of
  symbols, 56 px wide, dragged out again it opens; on the seam Enter does
  both, the arrow past the minimum narrows, the other arrow opens; Mod+Alt+S
  does both from anywhere; where the columns leave no room the rail stands in
  place of the drawer; `onSidebarCollapsedChange` of `attachWorkspaces` also
  hears the Workspaces islands render, which start from the mark
  `WorkspaceLayout` writes; with its `sidebarCookie` (the name of a
  JSON cookie) a change of `sidebarCollapsed` is kept at once, also before the
  frame has loaded; on the phone the menu's sheet shows the whole sidebar, and a
  focus the rail held goes to the menu button, or where the host has the phone's
  bar to its `navigation` (a selector of its buttons); it has no effect while the `Nav` holds something
  without a symbol: a fold or a deed without `icon`, a `tree`, a `list`, a
  `switcher`, a `search`; a
  fold's menu in the rail needs an island; switch it on only where the symbols
  tell the places apart), the grips of its seams and tables
  and the folds of the `Nav`, and answers `Dialog.confirm` and `useToast`; the
  drawer, the alert dialog and the toaster load on their first use, a grip
  when the pointer or the focus reaches it. A `Table` with column widths
  stands inside the Workspace, or the lines between its headings do nothing. A command of
  the page, such as "Narrow navigation" in a search, calls
  `toggleWorkspaceSidebar()`: it does what the seam and Mod+Alt+S do. What
  takes a function (a `primary` or `Nav` entry with `onClick`, a group menu)
  works only inside an island. Provide `href` for server markup.
  In a standalone host call `attachWorkspaces()` once outside islands and
  register its cleanup. Island workspaces attach themselves. For one
  server frame, `attachWorkspace(element)` also returns cleanup.
  A Cloud page with `ui="v2"` supplies the frame entry.

### Pane

A column that scrolls, with no padding: everything in it reaches both edges.

- `head` (a `Bar` or `Tabs`), `status` (what stays under the head while
  the column scrolls: a `StatusRow` of 52 px above a list, or a `Bar` of 40 px
  with the state of an open entry above a reader), `label`.
- `above`: `Pending` or a `Notice` between the head and the search of the
  list. See the [order above a table](list-queries.md#search-above-a-list-or-table).
- `width={{ min, default }}`: only inside `Pane.Split`; puts a grip on its
  line. A drag or the keys (arrows 8 px, Shift 64 px, Home and End to the
  limits, Enter or a double click back to the default) move the width.
  Widths reset on reload unless the split uses `persist` and the pane
  has a stable `persistIndex`. A grip shows only under the
  pointer, on keyboard focus and while dragged (on touch screens it stays).
  `width={{ min, default, narrow }}` stands at `narrow` in a split narrower
  than 1080 px, until the grip moves it; Enter and a double click go
  back there. Escape restores the state before that drag. A list of 432 px
  beside an open record stands at 340 at 1024.
  With `width={{ min: 320, default: 432, wide: "table" }}` a list beside a detail
  uses 41% of the viewport when the split has at least 1400 px. It stays between 768 and 1100 px until
  the grip moves. `onTabularChange` reports whether a desktop pane has
  768 px for single-line rows, starting with the first measurement.
  `width={{ fixed }}` keeps one width without a grip, for a page to read
  rather than to arrange (a visitor page, a wall screen).
- `detail`: the reader beside a list. What is open belongs in the address:
  render the detail only while the address names an entry. On the phone
  the detail is the page, and the title in its head is never cut: beside the
  actions the head keeps it takes a second line.
- `detailDefault` (with `detail`): a default preview beside the list on wide screens; on the phone it stays hidden until an explicit selection removes the flag.
- `back` (an `Action` with `href`: the list's address without the open
  entry, such as "Inbox"): the way back on the phone, one bar above
  the detail. `Back` is the rendered marker of `Pane.back`. Mark the close button `closes`. With
  `back` it gives way on the phone, so the detail has one way back. A long name (a search) is cut with "…" on
  one line; the whole name stays its accessible name and its hint. A detail
  that closes in place returns the focus to the row that opened it.
- `phone="sheet"` (with `detail` and `back`): on the phone the detail opens
  as a sheet over what it belongs to (a note's details) instead of a page of
  its own; that stays in sight, dimmed, with its head. The sheet starts 14 px
  below the top with a grip and scrolls inside; a swipe down, a tap on the
  dimmed content, Escape and the head's × (`closes`, which stays) take `back`,
  and the focus stays inside while it is open. On a wide screen it is the
  detail beside as before. Recipe: `detail-sheet.tsx`.
- `ownHead`: the content brings the pane's identity head itself (a
  ported head with the item's name and facts), so the way back carries
  itself alone ("‹ Planning") and the name stands once, in that head.
  Without it a pane with no `head` names itself after the way back.
- `backActions` (with `ownHead`): that head's deeds stand on the phone at
  the end of the way back's row ("‹ Groups   ✎ …"), placed and drawn as a
  `RecordHead`'s deeds there with `headScrolls`: symbols without a frame,
  room for two and "…", the way back's name ending before them, a deed that
  `closes` or `floats` giving way. The content's own head leaves them out on the phone,
  so each deed is there once. On a wide screen they are not there, also
  with `wideBack`; the head shows them.
- `wideBack`: the way back shows on a wide screen too, for a page that
  stands in the place of another one, not beside a list (a discussion in
  the place of its room's stream: "‹ Spring exhibition").
- `headScrolls`: the head scrolls away with the column, for a record's
  page whose `RecordHead` is tall (its facts, its problem). The full head
  stands first in the column; once no more of it is in sight than its
  line, that line fades in over the pane's top (56 px): the sign, the
  name (no sign of a problem or a note beside it), the quiet line and
  the facts that fit (from the first; the rest goes whole), and the same
  deeds. One short text or numeric fact marked `lead` stays by the name.
  The name wins over the remaining facts: they take only the room it leaves, and the name is cut
  only when it is longer than the line beside its deeds. The head's
  `tabs` stick under the line. On the phone the head scrolls away whole,
  its tabs with it, and no line comes: the way back (`back`) stays and
  carries the head's deeds at its end as their symbols, from the first
  render on (the head itself shows none there), so each deed is there
  once, as square symbols without a frame; room for two and "…". The app
  marks any more `wideOnly` (`Button`, `Menu`) and keeps them in its "…" or
  its foot; nothing gives way on its own, and while developing the pane
  warns of more. Without a way back the deeds go with the head. Nothing
  changes a height, so nothing jumps.
  The server draws the full head and the line unseen and `inert` (no Tab
  stop before any script). While the line shows, its deeds are there to
  press and to reach with the Tab key; what repeats the head is hidden
  from assistive technology, and what takes the focus never stands
  behind the line. A fact repeats in the line only with a text or a
  number as its value; a fact with a link stays in the head alone. Pass
  the head's `actions` in place, not as an element made beforehand: the
  line draws its own copy. Not for a pane whose content scrolls itself (a
  large table), and not in a phone's sheet (`phone="sheet"`), whose head
  stays with its grip. Recipe: `record-scroll.tsx`.
  A `Table sticky`, or a `Table virtual` alone in the column, under a
  `RecordHead` scrolls itself and needs no prop: on a wide screen the
  head gives way to the rows as they scroll, pixel for pixel, down to
  its line of 60 px (sign, name, deeds; the quiet line, facts, problem
  and note fade out, the sign goes to 32 px, the name to 16 px). Its
  `tabs`, the pane's `status` and the column head stand under it. The
  server's page and the first frame keep the whole head; with less
  motion a wide screen keeps it. On the phone the head, its tabs, the
  `status` and the way back scroll away with the rows, pixel for pixel,
  and come back (also with less motion: it follows the finger). Other
  content in the column, such as a search field or a notice above a
  `Table sticky`, moves up with the head's lower edge and stays, so the
  rows can be read in a low window too. A `Table virtual` beside other
  content scrolls with the column: the head stays whole on a wide screen
  and scrolls away on the phone. With two large tables in one column
  each `Table sticky` scrolls in its own part, which has room for at
  least four rows, and each `Table virtual` stands in full height and
  scrolls with the column; the head then stays whole on a wide screen
  and scrolls away with the column on the phone. The pane reads
  all that from the layout while the page is open: the head can arrive
  after the table or change to another record's, and what is hidden or
  has no height does not count. The column head and the group's row stay
  in view either way, and content that comes or goes above scrolled rows
  moves none of them.
- `scrollKey` (such as "mail-list"): back and forward bring the column
  back to where it was scrolled.
- `side`: the context column (the info column of a record, what a form
  feeds, a chart beside a table); quieter sections, a `more` link becomes a
  row. In a `Pane.Split` of exactly one main column and this context column
  after it, the context stands beside only where the split holds both at
  their default widths (400 px without a `width`). With less it gives way
  to the end of the main column, at its full width, and the split scrolls
  in one piece: the main column is never squeezed and nothing hides; it
  needs no room of the workspace, so the sidebar never becomes a drawer for
  it. `side={{ from: 1400 }}` asks for more room, in px of the split, for a
  main column that needs it (a table: beside only on a large screen). In
  any other split (a list, its reader and an info column) it stands beside
  as every column does. Put `side` on the inner column only: an outer
  `Pane detail` with `side` becomes the list's context column and moves
  under the list. A split with no measuring place above it (in a dialog, a
  sidebar, outside a `Workspace`) never gives way. A `Button opensSide`
  in the main column's head or status row changes the stacked form: the
  column opens as a drawer from the end, on the phone as a sheet.
  The head, status, content and foot move together and retain their state.
  Close with the × button or Escape; it closes by itself only when the
  split has room for the column again. The button may stand in the "…" of
  its bar: the column opens from there and hands the focus back to it.
  After a successful choice, call
  `closeSide(event.currentTarget)` or pass a ref inside the context column.
  This leaves a column beside the main pane in place.
- A detail that grows on a large screen is the same part: under the
  detail's one `head` (and what spans both, such as a `Cover`), a
  `Pane.Split` of what it is (a `Pane`) and who and what happened (a `Pane
  side`, `width={{ min: 280, default: 320 }}`). It stands in two columns
  from 720 px of the detail (a window of ~1680 px beside a list of 640 px)
  and in reading order below that.
- `wideOnly`: a task for a wide screen only, such as setting up a table,
  with a sentence explaining the restriction on phones. Follow
  [free states](rules.md#before-building-a-screen). The stylesheet switches
  the content. Use `Button wideOnly` for the action that opens it.
- `center`: the content stands in the middle of the column, across at its
  own measure (at most four cards of 240 px with their gaps) and in the
  middle of the height where it fits; taller content starts at the top and
  scrolls, and on the phone it always starts at the top. Only for a page
  with little on it and nothing beside it, such as the first start of an
  app without data: one `Text type="lead"` line and `Tiles perRow={4}` with
  the ways to start, without a sidebar. An app with one way to start puts
  its primary `Button` in an `Inline` under the line instead of cards. The
  line and the buttons stand centred, on the phone at the start. A
  `Section` under them (a few entries, such as what is still being
  deleted) keeps the start block's measure: its content 920 px across,
  centred. No line or
  box of its own; CSS
  alone, so the server's first render already stands there.
- `foot`: the buttons that end a form with a page of its own, the main
  one last ("Cancel", "Save"), as in a dialog's foot. On a wide
  screen a bar at the end of the content, its buttons at the end of the
  form's 600 px column. With `footFixed` it stands fixed on the phone
  (under 1024 px) at the bottom of the window across its whole width, above
  the safe area, whatever scrolls (the column, a split's page, a sheet):
  its buttons 48 px high, the main one taking the room the others leave.
  The page keeps 24 px and the bar free under its end, and a field that
  takes the focus scrolls above the bar, so the bar covers nothing; a
  toast or a `ProgressTray` stands 8 px above it. An on-screen keyboard
  covers the bar. A foot without the mark stays a bar at the end of its
  pane on the phone too. The author decides: a form whose main action must
  stay in reach takes a `foot`; there is no rule that counts fields. A
  form whose foot saves needs no `UnsavedBar`. Where a pane has both, the
  bar stands 8 px above the fixed foot on the phone, and floats over the
  column on a wide screen. Recipes: `form.tsx`,
  `form-detail.tsx`.
  A quiet note can be a `Text` in `foot` without `footFixed`: it wraps in its own area below a `Canvas height="fill"`, whose drawing scrolls above it; the pane supplies the separating line.
  For a status on the left and a limit on the right, give `foot` one `Bar` with both `start` and `end`. Omit `footFixed`. The bar spans the pane and sits at the bottom when the content fits. It scrolls with the last row of a long table. A bar with one side keeps the form width.
- `footFixed`: marks the one foot that stands fixed on the phone, the one
  with the page's main action; while it shows, `Workspace primary` does
  not float. At most one marked foot shows at a time; in development the
  console warns once per workspace about a second one, and nothing
  chooses between them. A marked foot counts only while its pane shows:
  not under an element with `hidden`, not in a column beside an open
  detail of its split (the phone shows the detail alone, or a sheet over
  the page) and not in a `wideOnly` pane. So a list and its detail may
  both mark their foot: while the detail is open, its foot stands fixed.
  The mark is in the server's markup, so nothing moves when the page
  comes alive.
- `footPhoneOnly`: the `foot` stands on the phone only; a wide screen does
  not draw it. For a page whose main action stands at the top right of
  its head on a wide screen: give the head's buttons `wideOnly` and the
  same buttons to the `foot` with `footPhoneOnly` and `footFixed`, so
  each width shows the action once and assistive technology finds one. CSS alone, so the
  server's picture is the live one and nothing moves across 1024 px.
  Recipe: `form-head-action.tsx`.
- children: bands, sections, groups, lists, tables, notices, `Text`.

### Pane.Split

When the stacked panes scroll together on a phone, give `Pane.Split` its own `scrollKey`.
  Use a different key for each view. Changing it starts the stack at the top.
  Back and Forward restore the saved position for that entry.

Panes side by side (list | reader, main | side). One hairline between, a
grip where a pane has `width`. Between two panes that both have a
`width={{ min, default }}`, the grip moves exactly those two: one grows as the
other gives way, each within its limits, and the other panes keep their width;
Enter or a double click puts both back to their defaults (and forgets both kept
widths). Elsewhere the grip moves the one pane with a width against the
flexible ones. A `Pane.Split` may stand inside a `Pane`
under that pane's `Tabs` head, after content that spans both columns (see
`record.tsx`).

A short task above the page is a `Dialog` (see "Overlays"), not one more
pane; `Workspace primary` never confirms a dialog.

### Seam

The seam between two columns that a layout of its own places, such as the
grid of a `SearchDialog`: `label`, `value` (the px width of the column
before it), `onChange`, `min`, `reset` (the default) and `max(row)` (the
most now, such as 55 % of the row). The grip of `Workspace` and
`Pane.Split`: a drag, the arrows (8 px, Shift 64), Home and End, and Enter or
a double click back to `reset`. Inside `Workspace` use `Pane width` instead.
`after` gives the width to the column after the seam, such as a preview at
the end of a `Dialog stage`: it grows as the grip moves to the start. Keep
the width the person chose for the next time (a cookie the page reads before
it draws the column), so the column never jumps when it appears.

### Bar

A bar of fixed height with one line below: `start`, `end`. A bar that ends
a pane's content, such as a short form's buttons, draws none, as the last
section; before a pane's `foot` both keep theirs where the foot shows. Height comes
from the place: 56 as a head, 52 as a status row, 40 inside a pane. Its
controls take their size from it too: 28 px inside a pane (also a bar in
markup ported from a mockup, such as a head's edge row with "‹ ›"), with
a hit area of 44 px on a touch screen. Below 1024 px, text-entry fields
are 44 px high with 16 px text. A bar in the content flow makes room for them;
heads, status rows and footers keep their frame heights. A folded search keeps
its 36 px icon width. Button-only bars keep their height. There is no size prop. Put
`Text`, `Tabs`, `RecordHead`, `Inline`, `Button`s, `Avatar` in it. Text in
a bar is cut to one line. Inside a pane a bar stands at the top (a line of
state under the head, as in `mail.tsx`) or directly after the fields it
serves (the buttons of a form or of a reply), never between entries. A line
of state that must stay while the reader scrolls goes into the pane's
`status` instead (40 px, as in `mail.tsx`). In a
column narrower than 480 px, a bar inside a pane whose `start` is an
`Inline` wraps: its things and its `end` flow as one line, one line stays
40 px, and only a second line makes the bar higher; a bar in `status` too.
A head and a status row keep their height.

The `start` keeps a least: its name at `--k2-start-least` (16ch, or all
of it, where it is narrower), or its open tab. Where the `end` does not fit beside the whole
`start` (six kept actions beside tabs on the phone), the end folds first:
its buttons that do not fit move into a menu "…" at its end, in their
order, the last first. If the end's last plain `Menu` "…" (no icon or
label of its own) is followed only by parts that never fold (a closing ×,
the primary), they are its first section; no second "…" stands beside it.
An end made outside the `Bar` (a helper's JSX, an island of its own)
cannot offer its "…": the bar then shows its own, "More in this bar". The primary action, a
closing ×, a `Menu`, a search and a button that opens a menu never fold.
People shown in the end (an `Avatar` that is no button) give way with the
buttons, unlisted. Only when nothing more can fold does the `start` shorten
with "…", down to its least, never to nothing; in a workspace's head its tabs
go first, whole tab by whole tab into "More", and its title last. The browser measures the fold once the
page is alive; before that the bar stands as it does when nothing folds
(the end whole, the start given way down to its least), so the server's
page is the live one wherever nothing folds. Only an end that has to fold
cuts, from its start, until the fold takes over.

### Band

A block of free height with one line below. `tone`: `note`, `ai`, `yours`,
`bad`, `warn`, `app` (the app's tint, for the one statement that belongs to
it, such as the name of a place without a `Cover`) (meaning only). Holds `Text`, `Row`, `Prose`, `Tiles`,
fields. An email message in a reader is one `Band`; chat bubbles follow `conversations.tsx`. `print`: the band alone prints,
without the page around it and without a script, such as a legal text.

### Cells and Cells.Cell

2–4 equal cells with a line between; stacked on the phone. Keep only the
four key statements here; put any further figures in a named `Section`
with `Facts`, rather than squeezing more cells into the strip. A cell:
`icon`, `color` (data colour of its area), `label`, `count` (a short number
beside the label, with its own room before the chevron), `current` (app
tint and `aria-current`, with or without a link), `value`, `meta`,
`href` (adds a chevron), `trend` (a `Spark` at the end of the value, such
as orders per day this week), `loading` (a bar lies on value and `meta`;
what is there keeps its room unseen under it, a value not there yet is one
line; symbol and label stay, a `trend` keeps its place unseen). Use for the
key statements of a record or the home of a place.
For overview numbers with a target elsewhere, use `href`: it stretches
the label link over the cell and draws the quiet chevron at its end, not
after the number. That placement is a gap for a mockup needing “›” right
after its value. Keep the cell plain if its target is already shown here;
never add a `Text href` inside a linked cell. Link each target once per
screen ([content links](look.md#content-links)).
State values keep their `Chip` or dot and word in their tone; they are
never links. Put the destination on `Cells.Cell href`, not on its state.

### Figures

The head of a page that people open [to read this number](rules.md#numbers-above-a-list),
such as "€48,310.20", the balance of an account:
`value`, `label` and `meta` (under it), `tone="app"`,
`trend` ([bar geometry](look.md#1-figures), `label` between `from` and `to` under
them, `status`), `figures`
(up to three `{ label, value, unit?, status?, link?, wide? }` at the end,
24 px each side of a line; `wide` leaves in a pane under 1180 px; in a
pane under 600 px the rest share equal columns under the main figure; a
value too long for its column breaks between its words, the state's dot
before the first). Once per page, at the top.
`href` and `onNavigate` on `Figures` or a side figure make the number a quiet
“›” target. A side figure with `status` stays plain. A number's `href` takes
precedence over a separate `link`, so a target appears only once.
Omit `href` when the target already stands on this page.
Linked words shorten with an ellipsis before the chevron; the full value stays in the accessible name. Number targets have at least 24 × 24 px of touch area without growing their row. Values without a target retain their plain markup; an empty `href` still names a target.

`loading` on `Figures` (and `Figures.List`) works as on `Cells.Cell` and
`Facts`: a bar on each value and on the quiet line, labels stay; toggling
`loading` moves nothing, as what is there keeps its room unseen (value,
unit, dot, link, history); a value not there yet (`""`, also `meta=""`) is
a short bar of its line. Values that come or change may take more room, as
any text. A refresh after the first render is said once ("Account balance: Loading…").

`Figures.List` (`figures`, `label`, `loading`) is the figures alone, for a statement
a ported screen draws in its `Canvas`: put it at the end of that row.
A secondary `Figure.link` is `{ label, href, onNavigate? }`: quiet meta
words followed by “›” beside the value; the number's own `href` comes
before it. Omit a link when its target is visible here or linked elsewhere
on the screen ([content links](look.md#content-links)).

### Tiles

For long titles in a media grid use `variant="media" titleLines={2}`.
File names default to one line.

Like things to press, such as attachments: `items: { icon, title, meta?,
href?, onNavigate?, color?, copy?, menu? }[]`, `more` (an action after them), `label`.
Never nested. With `color` the symbol becomes the thing's `Mark`. A plain
tile carries its own deeds at its end: `copy: { label, value }` (a copy
button, such as for an endpoint's address) and `menu` (its further deeds
behind a "…" named for the tile); the name gives way before them.

`variant="media"`: photos, pages and videos in a grid of at least 160 px; where
fewer than three of them fit (a detail's column), three share a row, on the phone two.
A tile adds `image` (its picture, 4:3), `video` (a video's address where the app has
no picture of it: its first frame becomes the picture, read in the browser only),
`kind` (`PDF`, `MP4`, a video's length),
`people` (the first is the owner, 16 px), `sign` (`{ icon, label }` at the
end of its quiet line, such as the sharing state) and `key`. `select: {
selected, onChange(key, on) }` puts a box on each picture; it shows under
the pointer, with the focus, on touch, and on all tiles while one is
selected; a selected tile is blue with a line inside its edge. `flat`: pictures
72 px high instead of 4:3, for media among other sections (a task's attachments).
For a separate quick view, set a media tile's `action` to a `RowAction` with
an icon, an accessible label and an `href` or `onClick`. The shortcut sits
opposite the checkbox. Pressing the picture still opens the main link.
`perRow={n}`: at most n tiles share a row and grow with its width; a tile
never gets narrower than 240 px for it. Where n do not fit, a row holds
half of them (four as 2 × 2, never 3 + 1), and below that one under the
other. On the phone a row always holds half of them, even below 240 px,
and a card's name there takes a second line before it is cut; it breaks
between words only, and a name of one word that does not fit ends in
"…". A card with a `preview` (a way to start) names itself in medium
weight, as the approved first start.

`variant="card"`: each thing a card in a grid (at least 240 px a card) for
an overview of things with a face, such as databases. A card
adds `stats` (`{ icon?, label, status?, yours? }`: "6 tables", "8 low"
in `warn`), `people` (an `Avatar.Stack` at the foot), `foot` (quiet words
at its end: "Editor · 2 min ago") and `trend` (a `Spark` at the top end, in
the card's colour), `preview` (a glance of what it holds across its top,
112 px, 84 px on the phone: `{ table: { columns, rows } }` as a small
table of words (a column `{ label, align: "end" }` for amounts), two columns on the phone, `{ page: { title, text? } }`, or
`{ icon }` for a thing that holds nothing yet, on a tint of the tile's
`color` in its ink when it has one (a template), neutral without; when every
card of the grid shows only a sign (ways to start: empty and templates),
the preview is 84 px (64 px on the phone) and the name stands without a
second mark; it is a picture, the card
keeps its name; a card with a `preview` wraps its `meta` instead of cutting it; keep its values short, about 12 characters a cell, so
nothing is cut at 1440 or on the phone: leave out what does not fit; the
phone shows a table's first two columns, so an amount comes second). The whole card opens its `href`. `create` adds the last
card that makes a new thing: dashed, `title`, `meta`, `href` or `onClick`,
and `choices` as round chips (templates). Cards hold no box and no line.
A `TileStat` accepts `href` and `onNavigate` for a number with a quiet “›”.
A linked or opening tile owns navigation: its stats stay plain. A stat with
`status` or `yours` also stays plain, since state never becomes a link.
Among media, `create` is the last tile too: a dashed picture with a plus,
then its `title` and `meta` ("New folder", "or drag files
here").

### Board

Tiles of an overview that the person arranges, such as the widgets of a
start page: `tiles: { id, size, title, source?, icon, color?, href?,
sizes?, onSettings? }[]`, `label`, and the content of a tile as the
children function `(tile) => …` (a `List`, `Facts`, `Text` or a state).
`small` is one column, `medium` two, `large` two by two; a row is 172 px
(a tile's list rows are 38 px, three to a row height);
four columns from about 960 px, two below; on the phone medium and large
take the whole width, two small stand side by side, each as high as its
content. `arrange={{ onOrder, onSize, onRemove, disabled? }}` arranges it:
grip, sizes S M L, "Settings" (`onSettings`), ← → ×; drag at the grip
or Space, arrows, Space on a tile; Delete removes. The board keeps no order
of its own: save what `arrange` reports. `onArrange`: a long press asks
to arrange. Use `foot` for an `Inline` under the tiles. Put the board directly in a
`Pane`. With no tiles, render [`Empty`](#states) in the board's place.
For dragging offer keyboard and menu alternatives. Show valid
destinations and a clear cancellation area. Apply a move only on a confirmed drop.

### BoardSizes

Use the size chooser beside a `Board` tile in a gallery. Pass `label`,
`value`, `offered` in size order, `onChange(size)` and optional `disabled`.

### Calendar

Use `Calendar` from `@k2b/ui/v2` directly in a `Pane` for a month of events
([recipe](../recipes/calendar.tsx)). For picking a date in a form use `DatePicker`.
Control `month` (`YYYY-MM`) with `onMonthChange`. Pass `today` (`YYYY-MM-DD`)
from the server, `timeZone` and the visible weeks' `events`. Language and
week start are inherited. `weekStart` overrides the latter (Sunday is 0).
For day, week and year views, or to create events by dragging over free time,
use `Calendar` from `@k2b/ui` in a [`Canvas`](#canvas).

- Give each event a unique `id`, `title` and `start` (date key, local wall
  time or instant). A date key defaults to `allDay`. With `allDay: false` it
  is an entry of that day without a time, such as a delivery or a deadline:
  no time and no "All day" appear, and it stands after the all-day entries
  and before the timed ones. The optional `end` is exclusive. Use `icon` and a data palette `tone` to distinguish kinds.
- `onDayActivate(date)` receives a date key. An event opens its `href`
  or calls `onEventActivate(event)`. `selected` is the open event's ID.
  `renderEvent(event)` supplies inline title content without controls.
  App actions belong in `toolbar`, editing in the app.
- The names of the weekdays stay below the month line while the page, pane
  or dialog scrolls. On a phone, one `toolbar` button with a symbol and up to
  12 letters stays on that line; without room it drops the symbol.
- A day shows three events and a button for all of them. Below 800 px
  in its own container the calendar lists the month's events by day,
  including today when empty. Use `empty` for an empty today or agenda.

### TimeCalendar

Use `TimeCalendar` from `@k2b/ui/v2` directly in a `Pane` or in a
`Canvas height="fill"` for planning: day and week with hours, 2, 3 or 4 weeks,
month, year and a list of what comes next. People zoom with two fingers, the
slider or `+` and `-`, and roll on without an end. Narrower than 560 px it is a
small month above the events of the chosen day. For a plain month use
[`Calendar`](#calendar). It fills the height of its place. Required: `events`,
`timeZone`, `now` (the server's clock) and `place` (`{ step, date }`).

- Write `onPlaceChange(place, { history })` into the address with that
  `history` (`push` or `replace`). The calendar moves by itself: afterwards
  only a `place` with a higher `go` moves it, also to the same place. Count `go`
  up for Back, Forward, a link and your own button, never for a place that the
  calendar told.
- `hourHeight` in that place is the height of an hour that the person chose.
  Keep it per device, not in the address, and pass it in the first `place`.
- An event has `id`, `title`, `start` and an exclusive `end`. Every occurrence
  of a series has its own `id`, and `repeats`. Give it an `href`; the first of
  its `lines` is the place. A changed event needs a new object. A click shows a
  small card, and "Open" calls `onOpen(event)` or follows `href`.
  `card={false}` opens at once. `open` is the open event's ID.
- `load` names the loaded, loading and failed days, and `onNeed(range,
  signal)` asks for more. `omitted` counts what the first page left out per
  day, and `loadDay(date, signal)` returns that whole day. `lastDay` is the day
  of the last event, if the server knows it: then the list says where it ends.
- `kind: "task"` shows a ring that calls `onCheck(event, done)`.
- `onCreate(draft)`, `onMove(event, next)`, `onResize(event, next)`,
  `onCopy(event, next)` and `onCheck` return a promise. The change shows at
  once and stays until `events` shows it. A rejected promise takes it back and
  shows the error, `false` takes it back in silence. Leave a callback out and
  nothing on the screen offers it; `can` limits a single event.
- Resolve `onCreate` and `onCopy` with the event you made, or `{ id }`. Without
  an ID the calendar can only look for a new event with the same title and time.
- Undo calls `onMove` or `onResize` again with the old times. Events with
  `repeats` offer none, because you ask which events of the series to change.
- `createKinds={["event", "task"]}` offers tasks in the small window for new
  ones, and `onCreateMore(draft)` leads to your own form.
- `eventMenu(event)` returns the menu entries of an event. `freeMenu(times)`
  adds entries to the menu of a free day or hour.
- `headControls` is the one place in the head for your own control, before
  "Today": a `Menu icon="filter"` that chooses calendars, with `marked` while
  the choice differs from the default. It gets the look of the list button.
  `instead` stands in place of the days when there is nothing to show (an
  `Empty`, a `Failed`); the head and an open menu in it stay. Build no row
  above the calendar for either.
- `onCommandsChange(commands)` hands you Today, Go to, New event and the steps
  with their keys, to register with the page's shortcuts. `accent` colors the
  mark of today.
- `controller` gives you `create()` for your own button, `createTimes()` for
  your own form, `dragIn(event, item, onDrop)` for a list beside the calendar,
  and `openShortcuts()` for the help. Do not build your own dragging over the
  calendar.

### Canvas

The only place for own drawing and own CSS (a map, a chart). `label`
(required), `height` in px. It must stand directly in a primitive
(`<Band><Canvas label="Map">{map}</Canvas></Band>` or directly in a `Pane`), never as a
component's root and never in a plain element. A `Chart` of `@k2b/ui`
fills it (`style={{ height: "100%" }}`) with `v2.css` alone. A `Calendar`
of `@k2b/ui` in a `Canvas` lies flat: no edge or corners of its own, never a
card in the screen; write no CSS for that. While the
drawing loads, fails or has no data, put `Loading`, `Failed` or `Empty`
inside the `Canvas`: with a `height` it keeps that height, so nothing
moves. `height="fill"`: the drawing is the whole pane (an editor, a frame
of another page). Directly in its `Pane`, it takes the height left under
head and status by layout alone, from the first render (never measure it
in a script); below 240 px the pane scrolls. In a `Pane.Split` on the
phone, where the panes stand one under the other, its pane takes the
height that is left, so the drawing still fills it. The pane asks only for
the drawing's 240 px, never for what the drawing holds: one drawing that
asks for no height of its own (a chat column) takes the whole height, and
what is taller (its history) scrolls inside it, the composer stays in sight.
No absolute positioning is needed. A fill `Canvas` holds one child, the
drawing: a second child stands in a row of its own under it and is cut away.
`sticky` (only without `height`): parts of the drawing may hold on the
pane's scroll with `position: sticky`, such as the foot of a letter being
written in a thread (a reply band), which stays at the bottom of the
view while the text runs below it. The drawing is still cut at its edges
but is no scroll box of its own, and its column draws no fade at its end.
A part that holds beside a long one, such as a record's details beside its
members, takes `max-height: var(--k2-sticky-room)`: what the pane's column
shows under what sticks at its top (a head's line). On a wide screen that
is the column's own height, so a banner of the shell above the page takes
nothing off its end; where the window scrolls (a phone), the window's.

### Preview

Keep the same frame and corners for Markdown and all supported media.
Keep loading and failure inside it. Remove redundant top borders and inherited
toolbars. Match the approved viewer layout in `Lightbox`. Group related
actions in one toolbar. Remove stacked controls and duplicate header pills.

A detail shows a 4:3 picture with `<Preview label={name} icon="camera" image={photo} emptyText={noPhotos} />`.
The optional caption appears under the icon only when there is no image
address. A slow or broken image keeps the icon alone.

`count="6 photos"` puts a number of photos on the bottom right corner, across
from `kind`. Pass the finished words: the application decides on language and
plural. Assistive technology reads them with `label`. The count stays while the
picture loads or fails. With the `emptyText` caption there is no count.

The count stands in white on a dark, slightly transparent gray, the same in
light and dark mode and in every application; it never takes `color`. While a
count shows, `kind` has the same ground, so both labels match.

### MediaSplit

Place a lead picture and its thumbnails beside a description. Pass a fragment
of `ImageButton`s as `media`, first a 4:3 image and then up to four squares.
For missing photos pass a single `Preview` with `emptyText`. The two sides
stack at 640 px of available width. A direct `Prose` child shares the inset.

### SectionBody

Put free content such as a timeline on the text edge of a `Section`.
Children sit 4 px apart. A new group with `separate` starts 14 px lower.
Use `Inline flow="facts"` for related values and `Inline flow="between"`
for a heading with actions at the end. Both wrap. Keep components that
already own their edge, such as a `FactGrid`, outside the body.

### ImageButton

Use `<ImageButton src={url} label={openLabel} onClick={openPhoto} />` for a
square crop that opens a lightbox. To show the whole picture use
`ratio="4/3" fit="contain"`. A positive `remaining` overlays the number of
additional pictures. Include it in the label. Use `pressed` for a toggle only.

### Cover

A picture across its place, such as a place's banner: `src`, `alt` (what
it shows; `""` when it is decoration above the place's name), `slim`
(above a task such as a form: 72 to 88 px instead of 120 to 180 px).
Directly in a `Pane`, at the top of a page or a detail, from edge to edge,
`object-fit: cover`. The height follows the place's width by CSS alone (a
third, 120 to 180 px; slim a sixth), so the server's page holds the room
and nothing moves when the picture comes; a quiet tint fills it while it
loads and when it fails. No `src`: no cover, never an empty band.

## Structure

### Section

For a fuller list elsewhere, give `more` its `href`. Link that
list here or from its overview number, once per screen; omit `more` when
the complete target already stands on this page. Its default “›” is not
a way to content already visible ([content links](look.md#content-links)).

Use `title`, `count`, `meta` and `actions` as in [section heads](look.md#9-dense-not-busy).
Use `search` for `SectionSearch`. Keep `summary` for essential information.
Other props include
`measure` (its head, sentence and rows keep the reading measure of `Prose`,
720 px of text, so a short list in a wide pane stays together; its line
still reaches the column's edges), `more` (one link under the rows, its
words on their text edge, never at the right: "All deliveries ›"; its
`icon` replaces the chevron, `chevron-up` for "Show fewer"; its
`meta` shows only in a
`Pane side`, where the link becomes a row), `id` (an anchor for a link
such as `/me#screen`), `level` (its heading: `h2` on a page, under the
page's one `h1`, and `h3` in a `Dialog`, whose title is the `h2`; pass `3`
where a pane's own head names its thing with an `h2`, such as a details
panel), children. No line under
the head or between entries, one line at the end that separates it from
what follows; the last section of a pane has nothing below it and draws
none. The section owns that line, so a
`Bar`, a `Notice`, `Cells` or a `Table` in it draw none of their own, and a
`Notice` that ends it meets its line. Use the [section head rules](look.md#9-dense-not-busy). A long title (a
question, a name) wraps onto more lines and the head grows with it; no word
is cut. Put `Row`s directly in a section, or a `Digest`, `Facts`, `Group`s.
A detail form may put `Field` and `Field.Row` directly in a `Section`;
use `Band` for a form without a section title.
A section of a list that people fold (such as chat sections) takes `open` and
`onOpenChange`: a chevron at the end of its head folds it, the app keeps the
state, and the section keeps its head, rhythm and line, without a frame (a
`Group` is a framed thing, not a part of a list).

### SectionSearch

Set `label`, `value` and `onInput`. The magnifier opens a focused field
over the section head. Escape and Clear empty it and return focus to
the magnifier. Leaving an empty field closes it. Filter the rows by `value`.

### Group

What belongs together, framed: `icon`, `color`, `title`, `count`, `meta`
(head grows to 56), `state` (a `Chip`; for a running state such as "Active"
`state={<Text weight="medium"><Icon name="gavel" /> Active</Text>}`; or an amount),
`actions` (text buttons),
`menu` (more deeds behind "…"), `folded` (starts as head only; its
chevron opens and closes it in place), children. No line inside; never a `Group` in a `Group`, and never in a
`Band` (the band's line would cut the frame). Groups stand in a `Section`
or directly in a `Pane`. A group's way (arrived → … → paid) is `Steps`
inside it.

## Content

### List and Row

`List` holds `Row`s (`label` names it; `color` is the colour of the app the
rows belong to, for the tint of the open row, the page's app
by default; `flush` puts the rows on the text edge of a section when the list
is its direct child, and elsewhere on the edge of a column that already has
padding, their faces and marks at 22 px). Rows part with the quiet line (`--k2-hairline-subtle`); the
clear line (`--k2-hairline`) only separates two things: a head and its
content, a list and its detail, one section and the next.

### ListGroup

Group rows of one kind with `label`, `count` and one optional quiet `action`.
See [first and later group heights](look.md#6-two-line-weights).
Use `Section` for independent content.

### Row

A linked `Row href` owns its one
destination: no links or navigation buttons inside its lines, meta, marks
or end. Keep those values plain; a menu or an in-place deed may remain.
The implementation permits separate controls beside its stretched title
link; this content rule deliberately uses only the row's link. A `Row`:

- `lines`: 1–3 texts. 1 line 40 px, 2 lines 52 px (second quiet), 3 lines
  72 px for sender, subject and preview. Use [Digest](#digest) for history.
- lead: `mark` (the thing's `Mark`: a base, a file with its thumbnail, a
  table; 24 px, 32 in a list that shows pictures of its things (a mark
  with `image` or `kind`, and the folders beside them); a row with a mark
  is 44 px, on the phone 56 with a mark of 40; a row of two or three lines
  among people, and in a `VirtualList` of two or three lines, leads with
  32 at every width, its marks and people alike), or `avatar`, or
  `state: { status, label }` (a run or a job: the dot of its state, `app`
  for running, named by `label` for assistive technology), or a
  quiet `icon` for a plain place or deed (`iconColor` gives it the data
  colour of what it belongs to, such as a date in its place's green: the
  symbol alone, no tile, 3:1 to the surface in light and dark), or a dot
  when `unread`.
  `badge: { icon, label }` sets a small symbol on the lead's bottom right,
  such as a pin on a pinned chat's face, in place of a mark by the name.
- `meta` (quiet note after the title, a count), `time` (top right). Title
  and `meta` share the first line in equal parts, and each takes only what
  it needs: a count or a number stays whole, a long note is cut with "…",
  and the title breaks only when it is longer than its part.
  Follow [row wrapping](look.md#4-rows-keep-one-height). Keep the full
  accessible name even when a fixed slot truncates it.
- Without `end`, `marks` appear at the end of line two in a two-line row. While
  they hold nothing (`marks={late && <Chip>…</Chip>}`), line two uses the whole
  width. A `Tools` or an `Inline` with nothing in it draws nothing and counts as
  nothing, here and in every other place.
  Reserve a third line only when content needs it.
- `states` (chips that must be read whole, such as the checks of a domain:
  colour, symbol, word): under the lines on the title's text edge; they
  wrap to more lines instead of being cut, on the phone too, and the row
  grows only when they are there.
- `action` takes one action. On the phone a two-line row without a time
  puts it under the text; `actionBeside` keeps it beside both lines at every
  width, for a list whose every row has a deed of one short word ("Take"). Where
  less than 160 px would stay for the title, a deed beside an amount (`time`)
  or `actionBeside` goes below the text, at any width. For related shortcuts put controls together
  in `end`. `titleId` lets a control reference the title with `aria-labelledby`.
  `endOnHover` reserves the space and reveals the end on hover or focus.
  It hides on touch. See [row actions](rules.md#before-building-a-screen).
- states: `unread`, `strong`, `current` (the open one, app tint),
  `yours` (you are next).
- `tick: { done, onChange(done) }`: a task. A round tick of 18 px is the
  row's lead (its symbol, mark or person give way), a checkbox named by the
  title: a click or Space ticks it off without opening the row. A `done`
  row shows the tick filled in the colour of done and its title struck
  through and quiet; nothing moves. The row shows what the app holds: a
  tick the app does not take (yet) springs back. On a touch screen the
  tick takes 44 px. It is never the square box of a selection: a row with
  a tick takes no `select`. Dates beside tasks keep their symbol; every
  lead of such a list is as wide as the tick, so the titles start in one
  line. `disabled` (a reader, a blocked task: the state shows, dimmed, no
  change) and `saving` (the change is on its way: a ring turns around the
  face, still for less motion; a second press waits); nothing moves between
  the states.
- `NowLine time="10:40"` (with `datetime` for machines) between two rows
  of a list in time order: a line of 1.5 px in the app's colour with the
  time at its start. It takes no height, so no row moves when it comes,
  goes or moves on; it covers the rows' quiet line. Put it where your sort
  key says: `nowIndex(keys, now)` is the index of the first row after now
  (the list's length when all are earlier). Assistive technology hears it as
  an entry "Now, 10:40".
- `select: { selected, mode: "tint" }`: the row currently chosen for pairing, with the selection tint and `aria-current`, without a checkbox, selection keys or `onChange`.
- `select: { selected, onChange(selected, { range }), active?, unavailable? }`: the row
  can be chosen (pair it with `StatusRow select` and a `SelectionBar`). Give it
  to every row that can be chosen, always. A box named by the title stands
  over the symbol, person or dot, in its place, so nothing moves when it
  shows: under the pointer and with the keyboard's focus, on a chosen row
  and beside one in the same list, and on every row while `active` (pass it
  while anything is chosen); on a touch screen only then. The boxes of a
  list stand on one line. Space on the row chooses it, Shift+Down or
  Shift+Up chooses the next row too; `range` is true for a click on the box
  with Shift and for Shift+arrow: set every row from the anchor (the last
  one changed without Shift) up to this one to `selected`. Shift+arrow
  reaches the next choosable row among the row's siblings, so keep the
  rows of a list side by side (as `List` renders them). A selected row is
  blue, also while it is
  `current`; `yours` and `selected` share that blue tint on purpose.
  `unavailable` is the reason a row cannot be selected. Its disabled box
  appears like other boxes, with a tip (hover, keyboard focus of the box or its row, tap)
  and an accessible description; the row still opens. Space does nothing and Shift+arrow skips it. When applying a
  range in the app, skip unavailable rows too. If a selected row becomes
  unavailable, the app must remove its key from the controlled selection.
- `drag: { data, label }`: the row can be dragged with the mouse onto a
  `Nav` place with `drop: navDrop(…)` (a mail onto a folder); it stays quiet in the list
  meanwhile. For a chosen row pass the whole selection as `data`. Not on a
  touch screen (a long press opens the row's menu); offer the same move in
  the row's menu ("Move") for the keyboard.
- `href` (+ `onNavigate` to open in place) makes the whole row open its
  entry; `onOpen` only for what has no address.
- `level` (1–6): the depth of the entry in a flat list, such as the
  headings of a note's outline. Each level stands 20 px further in (the
  step of `Table tree`), the sixth five steps; in a `List` it is heard as
  `aria-level`. Nothing folds: places that open and close are a `Nav`
  group's `tree` or a `Table tree`. `List treeLines` draws such rows as a
  tree (a note's "Contents"): a 1 px line per ancestor level beside its
  subtree and a short elbow into each row; the last row of a subtree ends
  its line, so none runs past the list. Such an outline's rows part with
  no line and stand at 32 px (44 px on a touch screen). Drawing only: keys
  and `aria-level` stay.

Rows may also stand directly in a `Section` or `Band`. In a screen ported
from its mockup (its own markup in a `Canvas`, the root marked
`data-port`), a `Row` placed directly in the port's own column starts at
that column's edge, text and line, as the mockups draw rows in a column; in
a v2 `List`, `Section`, `Band` or `Group` inside the port it keeps that
primitive's edge. `Facts`, an inline `Disclosure` and a whole `Section`
start at the port's edge. `Empty` and `Failed` centre their motif and
sentence in the column. A `Notice` spans the column with its words at least
12 px inside its tint. A `Digest timeline` needs no `data-port`: in your
own markup its icons start at that markup's own padding, in a v2 part at
that part's text edge. Do not pull them out with a negative margin; a port whose rows reach
the pane's edges gives them a padded column. A dialog keeps its own edge.

A row with an amount, a state and a deed in a narrow column (an invoice in
a 400 px panel): two lines `[customer, "€1,280.00 · due today"]`,
the number as `meta`, the state chip in `end`, the deed as `action`.

### Pending

Use `Pending` in `Pane above`. See the
[order above a table](list-queries.md#search-above-a-list-or-table). Supply a `label`,
which names the section for screen readers, and one item per kind of work.
Each item is a tile with `label`, optional `mark`, `count`, `detail`,
`amount`, `due`, `end` and a destination (`href` or `onOpen`). An empty array
removes the section. See `filtered-table.tsx`.

A tile can set a filter. Pass `current` while its filter is set, and give it
the target that takes the filter away. Count the items without that filter,
so the tiles stay. Keep the `label` of an item the same in both states: it
says which tile keeps the focus. Changing numbers belong in `count`.

The section decides the layout, so add no grid and no fold of your own: one
column below 880 px of section width, two from 880, three from 1560 (four
tiles stay in two) and four from 2340. Below 520 px a list of five or more
shows three tiles and "Show more". While the first items load, pass `loading`
to hold the space. Keep the old items during a refresh.

### Table

Pass `select.mode: "row"` to make the row choose its checkbox. A stable `rowKey`
and a named `rowAction` keep the round detail target separate. In this mode
`open` is inactive, even in the phone list. Use `virtual` for long results.
Both forms reserve 68 px per entry, and the column head is 50 px high.

Every table looks the same, with groups, with boxes, as a long list and with
personal columns. The column head and the group heads are 36 px high. Both stay
in view wherever the table stands in its pane; only an element of yours with
`overflow: hidden` around it takes them along (use `clip`). One line parts the rows
and the columns. The whole row goes one step stronger under the pointer: white
turns grey, a chosen row and the open row keep their tint. The first column has
weight 500, because it names the row. An app sets none of this. Inside a `Group`
a table has a small head and no lines.

For decisions on many rows, give a column `actions` instead of `cell`:
`{ title: "Decision", width: { min: 200, default: 260 }, actions: { name: (row) => row.number, words: (row) => state()[row.id] ?? [{ label: "Approve", icon: "check", onClick: () => approve(row.id) }] } }`.
`words` returns one or two actions, or a state: `running`, `done` (with `undo`), `failed`
(with `reason` and `retry`) or `blocked` (with `reason`). `symbols` takes one to three
functions, one per place, and the table sets their width. Set the running state inside the
click: the table does not read what `onClick` returns, so show a failure as `failed` yourself.
The table draws the states, lets one hurried click act once, and never opens the row from
such a cell. A switch takes `pressed`. The phone rows do
not show the column, so offer the same in `menu`.

The "…" of `menu` always shows and fills its cell. Leave `menu` out where no row ever
has entries; the table then has no such column.

When a table scrolls within a column, give its own viewport a unique history key, for example
`scrollKey="orders-rows"` on `Table`. Keep the surrounding `Pane` and the phone stack
(`Pane.Split`) on separate keys. The page can then restore each region on Back and Forward.

### ColumnMenu

For personal columns use one `createTableLayout({ columns, key, initial })` with
`<ColumnMenu layout={layout} />` in the bar and `columns={layout}` on `Table`.
Only declare permitted columns. Give each a unique, stable `id`. Set
`hideable: false` on required columns. The [free width](#table-columns) goes
to one column, as in every table. A column without a width has no line to drag.
The line between two headings changes just the two columns beside it. Both
widths keep priority over automatic sizes until the user resets the pair
with Enter or a double click.
Explicit choices override `from` and `below`. A hidden sort field has a shortcut to show it.
Follow [list queries](list-queries.md) for sort links. Use the same
layout in the compact menu. See [phone rows](#table-columns).

To filter a date column from its heading, set `filter` to a `dateRange`
field name and bind `Table filters={tableFilters({ query, state, onChange })}`.
Keep the field in the bar for phone rows. See [periods](list-queries.md#periods).

Read `initial = readTableLayout(request.headers.get("cookie"), key)` on the
server. Pass only this initial value to the island. The shared
`k2_table_layouts` cookie stores deviations by ID (widths, hidden, shown),
up to 64 changed IDs per table and 2,048 encoded bytes overall. App-prefixed
keys and column IDs use 1–64 ASCII letters, digits, underscores or hyphens.
Use `layout.unsaved()` and `layout.retry()` for a failed write with custom
controls. Omit the key for a temporary layout, or use `value` and `onChange`
instead of `key` and `initial` for an app-owned preference.

The table fills its container. Automatic widths yield before saved ones.
A line trades width only between the column before it and the next visible
one, and stops at either minimum. No line shows beside a `{ fixed }` column. Release to commit, Escape to cancel, Enter or double
click to reset both. `layout.reset()` restores the whole layout.

For one editable value at a time, use `Table rowKey` with a stable column
`id` and `editor={{ input, value, save }}`. See `editable-table.tsx` for text,
localized numbers, option values, calendar days and optional
`validate(value, row)`. The phone pencil opens the same draft. Keep a row
link separate. Enter saves, Escape discards, and Tab moves after success.
The popup of a choice or date takes Enter and Escape first.

For amounts in cents, use `input: "number", scale: 2` and keep `value`,
`validate`, and `save` in whole cents. The editor handles the decimal mark.
Use safe integers and an integer scale from 0 to 100. Without a scale,
the editor passes ordinary numbers. Add `nullable: true` to accept `null`
for a blank number. A date with `clearable: true` uses `""` for no date.

Pass cloneable rows with revisions. Check the snapshot's revision and
permissions on the server. Publish the confirmed row before
`save(row, value, { signal })` resolves. A `TableSaveResult` is void on
success or `{ kind, message }` on failure. Use `invalid` for correction,
`retry` for a safe retry, `conflict` with the latest row or `blocked` for
lost write access. If the promise rejects or a pending request is aborted,
read the row again and replace the old object. The server may already have
saved the value.
Use `readOnlyReason(row)` on the table or editor. Return `undefined` to
allow edits. Even an empty string locks the row or field. A computed column takes
`readOnlyReason` as text and has no editor. Remove unreadable columns and
rows from the data sent to the browser.

`columns[].sort` makes each sortable heading a button or link with a
sort icon. Use `tableOrder({ query, state, href, onChange }).by("amount")`
to supply the target and current direction together. For manual sorting,
`Table sort` takes the active column and direction for `aria-sort`. Use
`columns[].sort.pending` for the requested direction during a
[server sort](list-queries.md). Column titles stay in view when the pane
scrolls. The `sticky` option pins the first column horizontally. What scrolls
away above them is in the [order above a table](list-queries.md#search-above-a-list-or-table).

Give supplementary columns a minimum pane width with `from: 900` (CSS pixels).
Keep the opening column and the column that takes the rest visible. A hidden
column gives back its width even on the first server paint. To open a
preview separately from the row link, use
`rowAction={row => ({ icon: "info-circle", label: row.title, pressed: current() === row.id, onClick: () => preview(row) })}`.
The button keeps the primary ink and gains a background while pressed.
An `href` instead of `onClick` gives a separate link. For several shortcuts, such as
open and delete, pass one function each:
`rowAction={[row => ({ icon: "arrow-right", label: "Open: " + row.title, href: href(row) }), row => canDelete(row) ? { icon: "trash", label: "Delete: " + row.title, danger: true, onClick: () => remove(row) } : undefined]}`.
They stand side by side in one cell and show while the pointer or the focus is in
the row; a touch screen keeps them in sight. The symbols draw no box in the row's
tint, on the phone neither: what opens is blue, `danger` is red. Never build an "open" column beside a
delete shortcut. Each takes 28 px, and the last symbol ends on the table's edge. The
phone form keeps the shortcuts and the picture beside the selection box, but leaves
out a link to the row's own target. Pass the same action to a media tile.
A changed `Workspace sidebarCollapsed` updates the mounted rail without
writing the preference. Keep the list pane mounted when adding a detail.

Use `rowKey={(row) => row.id}` for quiet refreshes. New row objects with matching keys keep their mounted rows, selection and the table's row-opening control. A reorder moves existing rows; new keys mount and removed keys unmount. The desktop, phone form and mounted virtual rows share this behavior. Rows outside the virtual window still recycle unless focused. Without `rowKey`, replacing row objects remounts the rows.

Cell and `phone` callbacks receive the app's current object, preserving identity for `===`, `Set` and `indexOf`. Only a changed row object rerenders that row's callback contents during a refresh. The row-opening control keeps focus, but a rebuilt app-owned cell control can lose focus, and a menu created in the callback can close. Keep a context menu outside the callbacks when it must survive refreshes.

An input of your own inside a cell is removed, with its focus, whenever the table renders that cell again. What the person typed is lost, and an input that saves on blur can store a half-typed value: Chrome sends the blur as the input leaves the page. Three things render a cell again:

1. The cell callback reads a signal that changes, such as the whole list for a lookup by id.
2. The app passes a `columns` array with new column objects. Every cell renders again.
3. A row arrives as a new object. The cells of that row render again.

For one value per cell use the column's `editor`, which keeps the draft itself. For an input of your own, pass the ids as rows and build the columns once. The cell callback reads only whether the input is shown. The input reads its value itself, once, and keeps it as a draft:

```tsx typecheck
import { Button, type Column, Input, Table } from "@k2b/ui/v2";
import { createMemo, createSelector, createSignal } from "solid-js";

type Article = { id: string; name: string; price: string };

export function Prices(props: { articles: readonly Article[]; save: (id: string, price: string) => void }) {
  const byId = createMemo(() => new Map(props.articles.map((article) => [article.id, article])));
  const [editing, setEditing] = createSignal<string>();
  const isEditing = createSelector(editing);

  const PriceInput = (input: { id: string }) => {
    // Read once: a refresh does not overwrite what the person types.
    const [draft, setDraft] = createSignal(byId().get(input.id)?.price ?? "");
    const save = () => {
      props.save(input.id, draft());
      setEditing(undefined);
    };
    return (
      <span onFocusOut={save}>
        <Input ref={(field) => queueMicrotask(() => field.focus())} label="Price" value={draft()} onInput={setDraft} />
      </span>
    );
  };

  const columns: Column<string>[] = [
    { title: "Article", cell: (id) => byId().get(id)?.name },
    {
      title: "Price",
      cell: (id) => (isEditing(id) ? <PriceInput id={id} /> : <Button onClick={() => setEditing(id)}>{byId().get(id)?.price}</Button>),
    },
  ];
  return <Table label="Prices" rows={props.articles.map((article) => article.id)} rowKey={(id) => id} columns={columns} />;
}
```

Development builds warn once for each table and column when a render replaces the input a person is in.

Row keys must be unique. For a repeated key, the first row wins and development builds warn once per table. Matching group keys keep the mounted group action and its focus while the heading content updates.

### VirtualList

Use `VirtualList` for unbounded rows or set `virtual={{ restoreKey }}` on `Table`. Both use the same
ui-sdk virtualizer. `VirtualList` replaces `List`/`For`: `items` is the app's flattened rows, including the server page, `rowKey` is stable,
`label` names it, `restoreKey` names what it shows, `lines` matches the child `Row` (and `marked` reserves its
one-line mark/avatar; each row is exactly its slot, every line cut to one with "…"). Rows come from `row={(item, index) => …}`
(accessors; a row stays by its `rowKey` with its focus and an open menu, recommended for focus, menus and live data) or
`children(row, index)` (made again for a new object or place); either makes only mounted rows. `group(row) => { key, label, count?, action? }` groups
consecutive rows with sticky heads; `action` is one quiet text action at the end of the head's line, and a head follows a
changed label, count or action. `head` is the line with the column names that a screen ported from a mockup draws above its own rows: it stays in
view, group heads and revealed rows stand below it, and its height is measured (hidden on the phone counts as 0). Never
make that line sticky yourself; for columns of data use `Table`. Every entry, a group head too, is an item of the list and says where it stands among all of them. Ordinary `List` loads none of the virtualization code.
A windowed `Table` (`virtual` or `paging`) that fills its pane alone scrolls itself. Beside other content, such as an
admin page's sections or a notice over the list, it flows with the pane as they do, and the pane's column scrolls it.
Use `lines` for standard rows, a numeric `rowHeight` for a fixed custom
slot including the divider and `rowHeight="auto"` for expandable rows
measured by stable key. Use `loadingRow` for custom continuation markup.
Set `initialKey` to reveal a loaded row on entry. A saved position for
`restoreKey` takes precedence.

To move to a row from app code (a "next" shortcut, the focus back from an open entry), take the `RowsHandle` from `ref` on a `VirtualList`
or a `Table` and call `reveal(rowKey)`: it scrolls the least to show the loaded row whole, below a sticky group head, and focuses its chevron, link or button, else the row; also when called in the batch that brings the row. It returns
`false` and changes nothing for a key of no loaded row; it never loads a page. Never look the row up in the DOM: outside the window it has no element.

### VirtualTableBody

Use `Table` with `virtual` for library columns.

A table ported from a mockup keeps its own `<table>` markup and puts `VirtualTableBody` where its `<tbody>` stood: the same
engine, `items`, `rowKey`, `columns`, `estimate(item)` in px (drawn rows are measured), `restoreKey`, and `row={(item, index) => <tr>…</tr>}`
(exactly one `<tr>`; a group head is an item of its own). The table needs `table-layout: fixed` with widths on its head cells and no
vertical `border-spacing`. Loading more stays the app's: its "N more" row goes in a second `<tbody>`. With `paging` (as on `VirtualList`) the
body loads near the end and, after a reload or Back, the pages up to the stored place, stopping on a failed page or ten empty ones.
Without it, to come back past the server's page, the app reads the rows it held again and passes `loading` meanwhile.

Table selection covers loaded rows only; selecting all loaded rows leaves a mixed header while another page exists.

### Paging and restoration

`paging` accepts the infinite query's `hasMore`, `loadingMore`, `error` and
`loadMore` accessors. Add `hasPrevious` and `loadPrevious` together to
prepend older rows. The query owns the cursor and pages.

```tsx
const q = query.createInfinite({
  source: () => props.filter,
  initial: { source: props.filter, pages: [{ ...props.firstPage, filter: props.filter }] },
  loadPage: async (filter, { cursor, abortSignal }) => ({ ...(await readRows({ filter, cursor, signal: abortSignal })), filter }),
  getNextCursor: (page: { nextCursor?: string }) => page.nextCursor, // typed page: TypeScript infers the cursor from here
});
// After a source change the query keeps the pages and the cursor of the old source until the first page of the new
// one arrived, and for good when that page fails. The paged table therefore mounts only for a result of the
// requested filter: a retry of the old continuation would ask the new filter with the old cursor.
const shown = () => q.pages()[0]?.filter;
const current = () => shown() === props.filter;
const rows = createMemo(() => {
  const seen = new Set<string>();
  return current() ? q.pages().flatMap((page) => page.items).filter((row) => !seen.has(row.id) && seen.add(row.id)) : [];
});
// Keep the previous result's shape during replacement.
const previousRows = createMemo(() => new Set(q.pages().flatMap(page => page.items.map(row => row.id))).size);

<Show
  when={current()}
  fallback={
    <Show
      when={q.error() && !q.refreshing()}
      fallback={<Table label="Entries" rows={[]} columns={columns} loading={previousRows() ? { rows: previousRows() } : false} empty={empty} />}
    >
      <Failed text={t().failed} onRetry={() => void q.refresh()} />
    </Show>
  }
>
  <Table label="Entries" rows={rows()} columns={columns} rowKey={(row) => row.id} empty={empty} virtual={{ restoreKey: `entries:${shown()}` }} paging={q} />
</Show>
```

The retry of that `Failed` is `refresh()`, which reads the first page of the requested filter. `restoreKey` comes
from the result on screen, not from the request ([failed loads](data.md#failed-loads)).

For `VirtualList`, pass the same rows as `items={rows()}` and the same `paging={q}`. The app owns
updates to any loaded row. The query owns SSR pages, cancellation, source changes, request coalescing, cursor progress
and atomic invalidation. The UI calls `loadMore()` 600 px ahead, rechecks after empty pages, reserves three loading
rows (plain text lines by default; `loadingShape` gives them the lead, time, action, end and marks of the rows, `loadingRow`
on a `VirtualList` draws custom markup). The continuation offers retry
only while another page exists and loading failed or stopped after ten
consecutive empty pages. Retry calls `loadMore()`. The app owns
[refresh recovery](data.md#failed-loads).

After a successful retry, a grouped table or tile grid skips rows in closed groups and focuses the first new
item it can show. When the whole page is folded, the last group’s toggle takes focus. Keep the same group keys
and folded state across pages and views.

SSR supplies the first page of data. Server rendering and hydration
share a bounded initial window of 1,600 px. Fixed virtual rows truncate
titles to one line and retain the full accessible name.
In a three-line virtual `Row`, use one `Chip` or `Text` in `marks` alongside icons and an avatar.
Its label shortens with an ellipsis. Put more words in the preview or details.
`Table virtual` and `VirtualTableBody` measure their drawn rows: a cell may wrap, and a `Table` row may `expand`.
`headRows` of `VirtualTableBody` counts the table's head rows. Row indices and
list positions describe the loaded sequence; unknown totals are -1. Arrow keys/Home/End reach recycled rows.
Reload/back save only offset, loaded count and the top row's `rowKey` (on `VirtualList` and `VirtualTableBody` it
returns a stable string: stringify a numeric ID) (keep it free of secrets) under `restoreKey` alone
(no address), so derive it from what changes the rows (route, folder, filter), taken from the pages shown (each page
carries its source), not from the request; a new key keeps the old look and restores its own. Pages are re-requested up
to that count, then the list stands at that row again (else at the offset).
A failed page ends restoration at the loaded range with retry in view. Restore tree expansion through the route or `tree.expanded`. Browser find-in-page sees only mounted rows: offer server
search/filtering. Export/print from the dataset, not the DOM. Measured budgets and the full contract live in
[Lists and tables](/en/ui/v2/lists-and-tables#virtuallist).

### Table columns

`columns: Column<T>[] | TableLayout<T>`, `rows: T[]`, `label`, `color` (as on `List`: the
open row in the tint of the app it belongs to, a chosen row blue; rows part
with the quiet line, the column head with the clear one). A column: `title`, `cell(row)`
returning one value or `{ lines: [text, quietText] }` (two texts, see below), `align: "end"` for
numbers and amounts (their figures tabular; every other column keeps proportional figures), `width={{ min, default }}` (exactly that wide, cut text
never widens it; the line after its heading moves it, by a drag or the keys; `{ fixed }`: one width, no line to drag), `wrap` (a text column
breaks between words and is never cut; the row grows with it), `drop` (leaves on the phone with its width; the other columns keep theirs), `from` (shows from this pane
width in px on) and `below` (its counterpart: shows only under that width, gone
at exactly that width, so `{ title: "Amount", below: 900 }` gives way to "We
receive" and "We pay" with `from: 900`; both: between the two, and never when
`below` is not larger than `from`; a table that no pane holds counts as wide;
give both forms the same `sort`), `sort` (its head is pressed to sort:
`{ href }` to the page sorted so, with `onNavigate` to open it in place, or
`{ onSort }` for a deed). The phone rows have no heads: a sort given by
`href` stays in the address there; offer another order on the phone in the
page itself if it needs one.

One column takes the free width: the one with `rest`, else the first with
`wrap`, else the first that is not `{ fixed }` (the first one if all are). If
that column is hidden or leaves in a narrow pane, the rule runs again over the
columns that stay. Every other column keeps its declared width. A column
without a width is 200 px wide and gets narrower, down to 52 px, where the
table has no room. So declare a width for a column that holds more than a
short word, such as chips beside a meter, and set `rest: true` on a long text
that does not open the row (a log message after its time, an error after a
status). The last column never gets narrower than 52 px, so its button can be
pressed. When the declared widths exceed the pane, a table scrolls sideways; a
personal layout first shrinks automatic widths to their minimum.

Two texts of a cell stand beside each other, the quiet one 8 px after the
first on its baseline, when the table is at least 80 px wider than its
columns: declared widths, 160 px for a column without one, 44 px each for
the checkboxes and the "…" menu; hidden columns and dragged widths do not
count. All rows are then 40 px high, 44 with a `mark`. In a narrower table the
quiet text stands under the first in rows of 52 px, text top-aligned, the
checkbox centred. The quiet text is cut first, and the pointer shows both in
full. With `align: "end"` it stands before the number. Its column gets up to
160 px of the free room, unless its width is `{ fixed }`; the column with the
free width gets the rest, so declare its `width` or `wrap` when it holds
buttons. With a `wrap` column, `tree`, `select={{ mode: "row" }}` or no
declared width the texts stay under each other. Put at most two facts into a
cell; a third gets a column of its own.

People move the line between two headings. 13 px around it react, and it turns
blue under the pointer, with the focus and down the whole table during a drag.
The column before it gains what the next one gives, down to the next one's
minimum (the last column: 52 px). No other line moves. The arrow keys move it 8 px, with Shift 64;
Home and End go to the limits; Enter or a double click puts both columns back;
Escape cancels a drag. On a touch screen a short line marks each place to
drag, with a target of 42 × 46 px. A tap in that target, but beside the line
itself, goes to the heading under it. In a pane narrower than 480 px only a
personal layout has lines to drag. Do not add a second handle.

Chips, `Progress`, text buttons are fine in cells. `open(row) => { href } | {
onOpen }` makes each row open its entry. A column's `mark(row)` leads its
cell with the thing's `Mark` (a base's symbol 24 px; a file's thumbnail
or type 32, and every mark of that table with it; the table's rows are
then 44 px, as the mockup's lists), its
`avatar(row)` with a person (where the cell's words hold the name, the avatar is
decoration; where they say only when, it carries the name for screen readers); its
`icon(row)` leads the word with a small sign (a Tabler name, or nothing for a
row without one; never together with `mark` or `avatar`). Every row of such a
column keeps the sign's place, so all words start on one line: its `width` has
to include 22 px for it. A link or text button takes the sign into its area
only where it is all the cell shows. See `recipes/table-signs.tsx`. `phone(row)`
takes a `mark` as well; a sign stands there as `Text icon` in its lines.

`menu(row) => MenuEntry[]` gives each row its deeds ("Rename",
"Move to bin"), in groups with air between them: a "…" at the
row's end in a column of its own that keeps its room, shown only under the
pointer, with the focus in the row or while its menu is open (the row then
keeps the ground it has under the pointer), no Tab stop; a right-click or a long press on the
row and Shift+F10 on its focus open the same menu. The row's focus is its
link, or the row itself where it opens nothing. An entry's `key` ("F2",
"Delete") runs it there, once at a time, and a failure shows a toast; name
it in `keys` ("Del"). A field in a cell keeps the browser's menu and its
keys; a control or a dialog in a cell keeps its keys. The phone's rows work
the same. All rows share one menu. The open menu belongs to the row's
`rowKey`: its entries follow the row's data, a virtual table keeps its row,
and it closes when the row goes. A key's deed runs once per row, also across
the table and the phone's rows. A table inside a row keeps its own menu. Not
a `Menu` in a cell of its own: that stands on every row and reaches neither
keys nor long press.

Supply `rowKey(row)` for selection, a current row, grouping and other
identity-dependent features. `sticky` works independently.
Options include `select: { selected, onChange, all, row, unavailable? }` (a box
column; pair it with a `SelectionBar`), `current` (the open row's key,
tinted), `sticky` (first column stays while scrolling sideways), `group(row)
=> { key, head: () => JSX, meta?, sums?, count?, action? }` (group heads of 36 px on a light ground with a line under them, as wide as the columns that show;
`action` is one quiet text action after the head and figures, also on the phone; `groupsFold={false}` for groups that are
only headings, such as days: no arrow, the name on the text edge, always open;
`sums: { receive: "€1,240.00", pay: () => <Text>…</Text> }` puts finished sums below the figures of the columns with these `id`s, where
those columns show; `meta` shows only where no sum does, also on the phone; none below the first text column), `sort: { column,
direction }` (the column sorted now: an arrow and darker words in its head,
`aria-sort` on it), `phone(row) => { lines, avatar?, mark?, time?, marks?
}` (on the phone each row becomes a two-line row instead: `time` top right,
`marks` at the end of the second line, such as the entry's state chip).

`select.unavailable(row)` returns a reason or `undefined`. Its disabled
box has that reason as a tip and accessible description. Select-all
replaces the selection with eligible visible keys; clearing it clears the
selection. The app removes selected keys that become unavailable.

Provide `phone(row)` when the table needs a compact view. The switch
depends on pane width, columns and layout. See [phone sizes](look.md#11-the-phone-is-dense-too).
In a `virtual` table every phone row stands at 56 px and cuts its lines. `virtual={{ phoneRowHeight: "auto" }}`
wraps them and makes each row as high as its text (at least 56 px); a number is the exact height of every row,
such as 76 for a third line. Loading rows and the restored place go by it.
`open(row)` also opens a phone row. Keep its actions reachable there.

Rows in levels (folders, a page tree): `tree: { children(row), branch(row),
expanded?, onExpandedChange?, load?, more?, loadMore? }` with `rowKey`, not
with `group`. `rows` are the top level; an open row's `children` stand under
it, 20 px further in per level (at most eight steps). `children(row)` is
`undefined` while not loaded; `load(row, { signal })` fetches them the first
time the row opens (the arrow turns, a rejection leaves a red mark, opening
again retries). `more(row)` says that more children exist (`true` or a count); its placeholder tail automatically calls
`loadMore(row, { signal })` as it approaches. Root pages use `paging={q}` and app-owned `rows`. Add `virtual` to recycle tree rows; paging alone keeps loaded rows mounted. A branch page must add rows or end its level, since it has no cursor to prove progress. Forward the signal; unmount aborts requests. The table
is then a treegrid: one Tab stop, Up/Down/Home/End move, Right opens and
enters, Left closes (also a row that is still loading: its late answer
opens nothing) and goes to the parent, Enter opens the row, Space selects
with `select` (the boxes are no Tab stops). A level that pages says its
whole size (`aria-setsize`, -1 while `more` is `true`); a page that
fails shows `Failed` with retry at its tail, and Enter on the tail tries again; the focus
follows the new rows only while it waited on that row. `expanded` left out: the table keeps it, starting
with the way to `current`. On the phone only the top level shows.

`loading` (`true` or `{ rows?, lines? }`): the head stays and placeholder
rows hold the place of the rows. Existing phone rows supply their avatar
or picture, time, and marks to the loading shape, with or without groups.
With `select`, the box replaces an avatar and sits beside a product picture.
Extra loading rows repeat the last row's shape. Before the first page
arrives, the table reserves two text lines and any selection box.
`Table.empty` accepts `EmptyProps`, including `text`, `illustration`, `inlineAction`
and `fill`. For no matches use the [search or filter state](#states).
Keep the search and filter controls above the table.

### FactGrid

Use `FactGrid groups={[{ title, items }]}` for named groups of short attributes.
Each item has a `label` and `value`. Give a required item a localized marker
such as `required: "Required"`. Pass `missing: true` and a visible value such
as "Missing" to explain the warning. Cells wrap at 168 px.

### Facts

`items: { label, value, hint?, copy?, mono?, quote?, sign? }[]`: label 12 quiet, value 13, 32 px
per row; the label column is as wide as the longest label of that list
(80–160 px), so two `Facts` lists may start their values at different
edges. A record whose sections each hold `Facts` gives them `fixedLabels`:
one label column of 116 px (104 on the phone, a longer label wraps), so
every value of the record stands on one edge. `quote` shows a person's own
words (a customer's wish) with a quiet line at their start.
`total: { label, value }` closes a calculation (net, VAT, gross): the sum
stands strong under a line, and all values stand at the end of one column
with their digits under each other. Give amounts only; not with `inline`.
`sign: "+" | "−"` (the minus sign, U+2212) on a row of a calculation says
how its amount goes into the sum, such as a discount or a fee: the sign
stands quiet at the start of the amounts, the signs of all rows under
each other, and assistive technology reads "plus" or "minus". Write the
amount without a sign then ("€23.80"); a row without one keeps its place.
Recipe: `facts-total-sign.tsx`.
`lines` draws a hairline between the rows, unbroken across label and value
and never under the last row, 40 px a row: for facts that each hold a list,
such as what a template makes (its tables, views and rules). Not with
`inline`.
A value may be an action: a text `Button`, or a `Menu` named by the current
value, both with `flush`, alone or in an `Inline`. Its words stand on the
label's baseline and the row keeps its 32 px. On a touch screen it takes a
tap on 44 px; the row is that high only where the label stands beside it.
A linked value is 44 px high on a touch screen too, and its first line stands
on the label's baseline.

`copy` adds a copy button with that text; `mono` shows a value read sign by
sign (a token, a key, an ID, an address) in monospace, broken after its
signs (`/`, `.`, `?`, `_` …) and not inside a word, and selected whole by
one click. `inline` puts all on one
line with `end` (such as a print button). `loading` while the values are on
their way: labels, hints and copy buttons (not yet usable) stay, and a
quiet bar lies on each value. A value that is there (a refresh) keeps its
exact room unseen under the bar (lines, chips, wrapping); a value not there
yet (`""`) is a bar of one line. Give `copy: ""` where a value will have
one.

### Text

In a row, keep one shared baseline per line and at most two type styles
(font, size, weight). Only a table row may have three, which `Table` sets: the name
in 500, a quiet second line in `meta`, every other cell at 400. An accent is colour OR weight, never both. Codes such as `B-05-1` use the row
font with proportional figures, also in a table (only its end column is tabular). Units keep the row's size and are only quiet.
`mono` belongs in a `Facts` value for sign-by-sign reading or copying. Names and codes are never
cut mid-word: give their column room, wrap or drop a lesser column.

`type`: `meta` 12/16, `row` 13/20 (default), `body` 14/20, `lead` 18/24.
`weight` (`"strong"` 600, `"medium"` 500 for a state or amount that stands
out a little), `muted`, `tone` (`ok`, `warn`, `bad`, `ai`, `draft`, and
`app`: the app's ink at 4.5:1, for what belongs to the app), `href`
(words that lead somewhere; blue is only for the main action),
`newTab` (with `href`: opens in a new tab, so a form beside the words keeps
what was filled in, such as terms to accept), `icon` (a quiet symbol 6 px
before the words, held to them on a wrapping line, such as the kind of a
table in a list of names), `wideOnly` (words the phone leaves out, such as
a count beside a head's actions; never the only place of what a person
needs).
Every value that refers to a person, place, document or other destination
uses `Text href`: it renders an `a` and keeps the surrounding ink. Its place
decides whether the line under it shows at rest: not when the link stands
alone, always in a sentence ([content links](look.md#content-links)). A
`Text` around the link, such as one for its weight, changes nothing. Any other
element beside the link counts as words, even an empty one. Do not
add a blue tone, a line or a rule that hides one. A link that leads with its
`Mark` counts as alone everywhere. No `Text href` inside a linked `Row` or
`Cells.Cell`; each thing is linked once per screen. Overview numbers use
a quiet “›” only for a target elsewhere.
A state word, `Chip` or count with a state tone is not a reference: keep
its dot and word in their tone, without `Text href`; the tile/head links.
A standalone `Text href` in a column, its `Inline` row or a `Facts` value
reserves at least 44 × 44 px on touch screens. A link inside a sentence
stays inline. Without `type`, text takes the role of its place.
Preserve the complete accessible text when a value is clipped.
Use [shared hints](rules.md#what-to-use-for-what) for controls.
In a column it is a block with the text edge; in a bar or row it runs
inline. Emphasis is a weight, never a size.

### Hit

Wrap matching letters inside text with `Hit`, as in `<Text>Re<Hit>port</Hit></Text>`.
The app tint highlights each match. Ink, weight and place
stay, so rows with their hits marked stand exactly as without. The app
knows where its hits are and wraps each one (recipe `conversations`,
state `searched`). Never use it for emphasis or a state.

### VisuallyHidden

Words only for assistive technology: a screen reader reads them where
they stand, the screen shows nothing, and the layout does not change.
Use it for words that complete a name the screen gives by place, such
as "open receipts" after a count, or for a column head whose column
shows no words of its own (the actions at a row's end). It is never a
hiding place for an action, a link or words a sighted person needs.
A control names itself: a button without words by its `label`, a
`Check` whose row already says what it does by `labelHidden`. A change
that happened goes through `announce`. Never write a hidden class
yourself.

```tsx
const delivery = <Row lines={["Deliveries"]} meta={<>12<VisuallyHidden> open receipts</VisuallyHidden></>} />
const heading = <th scope="col"><VisuallyHidden>More</VisuallyHidden></th>
```

### Prose

Reading text (14/22, measure 720): `markdown` (rendered safely: no images,
safe links only) or children. A Markdown table reads like a small table
(cells 12 px apart, the head as a Table head); align a column of numbers
right (`--:`) and its figures line up. `compact` for short text a person
wrote (a comment): tables become lines of text, headings stay at the
text's size. As a part of a column it carries the column's edge; inside an
entry (a row's line, a comment drawn in a `Canvas`) it takes none of its
own and starts on the entry's text edge. Opening a pane under its head (a
page of Markdown), it keeps the edge's air above its first words; in a
dialog or a sheet it stands on the title's edge. Put it there directly, no
wrapper and no `Section`. Markdown a person may edit in a form, such as
instructions in a settings dialog, is a `MarkdownField` from
`@k2b/editor/field`: it reads as `Prose` and loads the editor only to edit.
Use `quiet` and `onBlur` for a description saved in place. For a comment,
use `rows` and `maxRows` to bound growth and `send={{ label, busy }}` with
`onSubmit` to keep the arrow beside the text.

### Inline

One line of things with the one gap of 8 px, such as chips after a count
in a `Bar start`. Use `wrap` for multiple lines. Use `flow="facts"` or `flow="between"` for those arrangements. With `loose`, icon and text pairs
(`Text icon`) stand 14 px apart, so each pair reads as one beside the 6 px
inside it; wrapped lines stay 8 px apart. In a column narrower than 480 px it wraps onto more
lines instead of cutting a thing. In a table cell its `Text` gives way to
the marks beside it (a symbol, an `Avatar`, a `Chip` keep their size): the
name wraps in a small table and ends with "…" in one with column widths.

### Tools

The small place of deeds where no bar stands: the corner of a card, the
head of a board's column, ported markup. Its `Button icon`s and `Menu`s
stand at the bar's small size, 28 px, with 44 px to touch on a touch
screen; `Tools` has no height, padding or line of its own, so it takes
none of the card's room. `Button` has no size prop: the place sets it.

### DayBar

Set `from` and `to` in whole hours. Each entry in `spans` takes `start`,
`end`, `label` and optional `color`. Use fractional hours for the bounds
of a span and optional server time `now`. Give the bar a `label`.

### Icons, avatars and chips

- `Icon` takes `name`, `label`, `tone` and `color` for a meaningful data colour.
  Without a label it is decorative.
- `Avatar` takes a `Person`. Use `soft` for tinted initials and `decorative`
  when adjacent text already names the person. With `image` the picture
  lies over the initials: while it loads and when it fails the initials
  show, and nothing moves. Beside the name (`RecordHead`, a `Button`) the
  avatar is decoration and says nothing a second time. A `Row` of two or
  three lines that a person leads gives the avatar 32 px by itself. Where no
  v2 place sets its size, such as a ported table whose row has two lines on
  the phone, `lines={2}` (or 3) says what it leads and takes those 32 px; the
  port shows the avatar of the lines it has.
- `Dot`: a small round dot of a state: an unread row, something new behind
  a switcher. `status` is a state, `app` (the app's colour) or `new`;
  `label` names it for assistive technology ("Unread"). Without a label
  it is decoration, so the words beside it say the same.
- A tag can use `compact`. For a removable `Chip` pass
  `remove={{ name, onClick }}` and omit its own click or link target.
- `Chip`: exactly one kind: `status` (dot + word), `yours` (+ `dot` for
  "in progress"), `tag` (+ `color`), `amount` (`out` or `in`), `ai`, or
  plain; `icon`; `onClick` or `href` makes it a control, `pressed` marks an
  active filter. Never a colour without a word. `status` is `ok`, `warn`
  or `bad`: `ok` is normal; its dot is green inside the chip's own green ground and grey in a `quiet`
  chip, where it stands on its own; a problem uses amber or red.
  Three other states ask
  for nothing: `neutral` (a grey dot: it is so, "Online", "Draft"),
  `open` (a hollow ring: not yet or closed now, "Opens Sat at 10:00"),
  `running` (a blue ring that turns, still for less motion: "Active").
  Colour stays for state only; "Paused" is `warn` or `open`.
  `amount="in"` uses text on the surface; `"out"` uses secondary text on n100, both with a control border and direction arrow; supply the sign in the text. The host may set `--k2-amount-in` / `--k2-amount-out` as readable inks per theme (4.5:1 on their tint and surface); the badge derives a 10% tint from the one ink. `variant="mark"` keeps the arrow in a circle and the number without a badge ground; at a row's end or time it keeps the badge's end padding, so in and out figures end on one edge. A table and its phone form draw both variants as a 14 px arrow without circle, 6 px and the figure, without ground or border. Table amounts default to plain tabular numbers; in an app with an approved money-direction language both may stand in rows, where they inherit the row's type and weight; the arrow names its direction in the inherited locale.
  With `status`, `quiet` drops the tinted round: a grey dot for `ok`,
  a coloured dot for `warn` or `bad`, and its word on the chip's height. A state that asks for
  nothing keeps its word in the ink of the text ("● Active"); `warn` and
  `bad` colour their word too, keeping the row's weight ("● Urgent"). Colour and mark carry the state. Use it for a column of states in a dense table or list, where a
  chip on every line is too loud.
- `Progress`: `value`, `of`, `label` ("Working day 5 of 22"), `status`
  (`warn` almost full, `bad` full: the bar says it in colour too, beside the
  chip or words that say why).
- Data palette: a colour the person gives a thing (a base, a choice, a
  card) is one of `dataColors` by name; store the name, style with
  `dataColor(name)` (a token: tone on light, light step on dark, chip text
  4.5:1 in both), name it with `useDataColorNames()`, read old values (a
  name or a tone's hex) with `dataColorOf`. Never own hex lists or own
  dark steps.
- `Mark`: what a thing looks like. `icon` + `color` (its data colour, or
  the colour of its kind: table, form, PDF), `image` (a thumbnail over the
  symbol; while it loads and when it fails the symbol shows), `kind` (the
  type on its corner: `PDF`), `label` (without one it is decoration beside
  its name). The place sets the size: 20 in the sidebar and in a sentence,
  24 leading a row or a cell, 32 there in a list or table that shows
  pictures of its things (`image`, `video` or `kind`), 36 on a card. In a sentence write `<Inline><Mark icon="table" /><Text weight="strong">Orders</Text></Inline>`.
  Give `Row` a video thumbnail with `mark={{ icon: "player-play", video: clipUrl }}`. When there is no
  `image`, the browser loads a still after mount. The icon remains on failure. The row owns the whole tap target.
- `Avatar.Stack`: `people`, `max` (3, at most 5), `total`, `label`. People
  over each other with a ring and "+n"; one picture with every name. With
  `total` "+n" counts the rest of everyone when `people` holds only the
  first (give a `label` with the total). In a narrow place (a 90 px column)
  it shows the faces it holds whole and counts the rest; the count is as
  wide as its digits ("+1" to "+999"), always right and never cut, from the
  first render.
- `Spark`: `values` (oldest first), `label`: what the bars say as one
  sentence ("Workshop: up from 12 to 41 changes in 7 days"),
  never only the title of the data. A few bars of a short history, the
  last strongest; beside a number, never instead of it. Sparks side by
  side that compare should share `max`: the same value then has the same
  height, and a value above it stands at the top. `color` gives it the
  data colour of the thing it belongs to where that differs from the colour
  around it (an app's figures inside the Administration shell).
- Data colours (`color` of `Mark`, `Avatar`, `Chip tag`, `Nav`, `Tiles`, `Spark`,
  `Group`, `Cells.Cell`, `Digest`, `Preview`) are validated: a hex colour, an
  `oklch()` or `var(--…)`; anything else renders neutral. For a hex colour
  the primitives derive readable foregrounds themselves (symbols and bars
  3:1, type 4.5:1, light and dark), so a pale yellow works too.
- `Preview`: `label`, `icon`, `color`, `image`, `kind`, `count`. The large picture of
  the open thing at the top of its detail, 4:3 from text edge to text edge;
  the symbol stands while it loads, fails or is missing.

### Ticks

Pass `slots` oldest first. Use `ok`, `warn`, `bad`, `none` and `open`.
Overflow clips the oldest slots first. Supply a `label` with subject,
period and outcome. `color` defaults to the app colour. Use `stretch`
in detail. See [bar geometry](look.md#3-data-in-rows).

### RangeBar and Heat

- `RangeBar`: `from` and `to`, or `ranges` (several on one track, such as
  opening hours with a break; `[]` for a closed day), on the `domain` the
  rows of a list share; `stops` (colours by meaning along the scale),
  `label` (every range in words: "Tue: 08:00 to 12:00 and 14:00 to
  18:00") or `decorative` when the values stand beside it as text.
- `Heat`: `days` (`{ date, count }` per day, at most the 53 weeks shown, from
  one bounded aggregate), `today` (a date key from the server: the last day,
  marked), `label` ("Emails per day"), `unit` (a count in the app's words),
  `detail` (a second tip line per date, such as "6 incoming · 4 sent"),
  `summary` (the line above, from the total and the days shown, such as
  "… emails in the last 12 months · average 6 per day"), `color` (a data colour
  that keeps 3:1 at its strongest; default the app's ink). One column per
  week, newest at the end of the writing direction; four tones over the
  distinct counts, the busiest day always the strongest. Fits its place,
  days up to 12 px, never cuts the newest weeks. The arrows walk the days;
  one shared tip shows day and count on hover and focus.

### Reactions

`Reactions label reactions={[{ key, emoji, count, own?, label? }]} onToggle? add?`:
reactions to a comment or message, a round chip per emoji with its count,
as high as a tag (24 px) and without a frame, pressed (app tint) where the reader reacted; `label` on a reaction
says who reacted (its hint). A press calls `onToggle(key)`; the app adds or
takes back the reader's own and passes the new list; the chip keeps its
place and the focus. `add: { onPick }` opens the searchable emoji picker,
a popover on a wide screen and a sheet on the phone. Its `label` is optional
and defaults to "Add reaction" in the inherited locale. `add: { label,
choices, onPick }` offers a short list instead; `add: { label, onOpen }`
opens the app's own picker at the button. A pick closes the built-in panel
and calls `onPick(emoji)`. The app owns counts, distinct-emoji limits and
save errors; at a limit, allow existing emoji and reject new ones in that
callback. Without `onToggle` the chips are no controls. In a column the
group stands on the text edge. Emoji and count stand 4 px apart. The add
button is a sign alone, with a quiet surface under the pointer. On a
coarse pointer all stay 24 px high, with 8 px gaps; their hit areas reach
44 px high and meet without overlapping.

### EmojiPicker

`Reactions` loads the picker module and its data only after the first open of
“+”. Loading and retry states keep the panel in place while they arrive.

`EmojiPicker onPick` is a labelled search and an emoji grid for a v2
`Popover` or `Dialog`. Mount it only while open: it loads the shared emoji
data then, with visible loading, no matches, and failure with retry. Search
matches English and German names, keywords and shortcodes. Enter in search
picks the first match. Arrow Down from
search enters the grid, arrows move by cell or row, Enter picks, and typing
returns to search. The containing overlay owns Escape and focus return;
close it in `onPick(emoji)` when the pick completes the task.

### PaneName

`PaneName name="…"` in the head `Bar`'s `start` of a `Pane detail`, with
what the place shows meanwhile as children ("4 of 12", or nothing): once
the first part of the pane's content (the object's own head) scrolled away,
the name of the object stands in that place, cut with "…", so a long
detail keeps saying what is open. Both share one place: the head keeps its
height and line. Only the shown words are there for assistive technology.

### TileButton

Use one tile for an action, destination or choice. The parent owns layout.
Tiles may stand one below the other directly in a section, a dialog, its form or
a popover: they keep the text edge there, as a field does. Put them in
`Inline wrap` to share a line.
Give it a `label`, optional `description` and one of `icon`, `visual` or
`picture` (above the words, drawn from `Picture`; every tile of the group has
one or none has). A `description` that can change names its other sentence in
`reserve`, so the tile keeps its height.
Destinations use `href`, optionally `onNavigate` and `current`. Actions
use `onClick` and may expose `pressed`.

Use `type="radio"` with shared `name`, `value`, `checked` and `onChange(value)`
for one choice. Independent choices use `type="checkbox"`, `checked` and
`onChange(checked)`. With a visual choice `labelHidden` retains the
accessible label and excludes `description`. Use `disabled` when unavailable.

## Controls

Text-entry fields are 44 px high with 16 px input text below 1024 px,
from the server page onward, in every focus, error, disabled or filled state.
This includes selects, dates, times, colour codes, one-time codes and searches,
also in compact bars and filter editors. Textareas keep their rows and growth;
tags can wrap. From 1024 px, fields keep 36 px and 13 px text, also on touch
screens. Compact buttons keep 28 px.
Use `danger` for destructive buttons, `closes` for a detail's close button,
`opensSide` for its context drawer and `beforeNavigate` for link guards.


- `Button`: `variant` `primary` (tinted, one per page), `secondary` (default, soft neutral fill), `ghost`,
  `text` (quiet, in heads and at row ends), `ai` (plum tint, a deed the
  assistant does with the person, such as "Investigate" on a failed run; its
  words are the verb alone, never the assistant's name, and assistive
  technology hears "Assistant" as its description; no primary,
  so it may stand beside the page's one); `icon`, `avatar` (an
  `<Avatar {...person} decorative />`, such as the one a thread is assigned
  to; the face comes with `Avatar`, so a page without one loads none of
  it), `href` (+ `onNavigate`, or
  `download`: `true` or a file name, the browser saves the file),
  `onClick`, `menu` (chevron), `forward`, `about` (the id of what the deed
  is about, such as a row's title: its name is its own words, then those;
  `Row` does this for its `action`), `evenDigits` (words with
  a day or number that changes while the button shows keep their width),
  `reserve` (the other words the button can show, such as "Try again" on
  a dialog's "Start chat": it is as wide as the longest from the start),
  `flush` (a `ghost` or `text` button
  with words that starts a value: its words stand on the text edge; also on `Menu`
  and on the button of a `Popover`. A choice menu keeps room for its
  longest value even inside a wrapper that fits its contents),
  `disabled` (dimmed), `reason` (with
  `disabled`: why the deed cannot be taken now, such as "Assign the payment
  first"; the button keeps the focus (`aria-disabled`), a press does
  nothing and shows the reason as its tip, as hover and the keyboard's focus
  do, and assistive technology hears it as the description; while a reason
  holds, the button is no submitter: do not send a form through it, as
  `requestSubmit(button)` throws; Enter in a field sends nothing only while
  the button is its form's first submit button), `busy` (a
  turning sign over the label while its deed runs, such as a save: the
  width, the look and the focus stay, a second press and a second sending
  of the form do nothing), `pressed` (a toggle such as a favourite star:
  `true` is on, its symbol and words in the one colour of pressed, `false`
  is off; not for links or the primary action), `type`, `keep`
  (deprecated: head actions stay on the phone by default), `floats` (the head's twin of `Workspace primary`:
  it leaves the head on the phone, where the floating button stands for it), `wideOnly` (a deed for a wide screen
  only, such as opening a table's settings, or a head's deed that the app keeps elsewhere there, such as in its "…" or
  its foot: on the phone the button is not there, by the stylesheet alone; `Menu wideOnly` and `Popover wideOnly` as
  well), `tip` (what its tip says). Without children
  it needs `label`, which is its name and its tip: on hover after a moment,
  on a neighbour at once, on the keyboard's focus at once, never on a touch,
  and gone with a press, Escape or an open menu. Give `tip` where the name
  says more than the eye needs (`label="Open invoice IN-1840"`, `tip="Open"`),
  or on a button with words for what they leave out; there `title` is the
  same. The browser's own hint is never used: no `title` on a symbol. With children, `label` is its name only where the
  words alone do not say enough, and it begins with the words.
  Bind `mutation.create()` from `@k2b/stdlib/solid`: `<Button mutation={save} action={() => save.mutate(vars)}>Save</Button>`.
  The binding sets busy while the request runs. Bind the same mutation
  on submit. Cancel calls `mutation.abort()`. See [Changes](data.md#changes)
  for `failed`, reporting and retry.
- `SettingsCategory`: `title`, `summary` (one sentence), `warning` (one
  sentence at the top of the card), its `Setting`s as children and `rare`
  (settings people need rarely, folded at the end of the card). One topic
  of a settings page: title and sentence beside one card with the rows,
  above it where the column is narrower than 900 px. The closed fold says
  how many of its settings changed. It opens when one has an error; the
  first wrong field of the page then takes the focus, unless the person is
  at work in a field or its list. It never saves: `UnsavedBar` or
  `createSettings` does. Lists, tables and deeds stay in a `Section`.
- `Setting`: `label`, `name`, `hint`, `error`, `was` ("12 hrs": an unsaved
  change says "changed · was 12 hrs"), `default` ("8 hrs", quiet at the
  same place until there is a change), `action` (one quiet deed, such as
  "Reset to default" while the value differs from its default), `compact`,
  one control as child. One setting of a settings page in three fixed
  places: the name (13, 500) with its hint, the previous or default value,
  the control in a column of 300 px. By its column, not the window: below
  850 px the previous value takes the hint's place, below 600 px the
  control goes under the name; an error comes before both. Nothing in a
  row moves another row: pass `error`, `was` and `action` always, also
  while they are `undefined`, so their place stands from the start. An
  error has one line more than the hint; a longer text ends in "…" and
  opens on focus. A number's unit is plain text (`end="h"`) and is read
  with the name; a password's `was` says only "changed"; a `multiline`
  text has three lines at least. Never stack `Field`s
  as a settings page. Every control of a group of settings starts on one
  edge, and every word in it (a value, a placeholder, a chip of
  `TagsInput`, a chosen entry, a date) stands in the row type, 13 px on a wide screen and 16 px below 1024 px; a placeholder differs only by its quiet colour. Do not set type
  on a control's parts: the rule `v2-field-type` reports it.
- `Field`: `label`, `name`, `hint`, `error` (replaces the hint and keeps
  its room, so nothing under the field moves; marks the control), `optional` (one quiet word at the end of the label line: a unit
  such as "seconds", or "optional"), `action` (one quiet deed at the end
  of the label line instead, such as "Reset to default"; the field
  keeps its height), one control as child. Place fields directly in a
  `Band`, or in a titled `Section` for a detail form; a short form directly
  in a pane's column keeps 12 px before each field as well, so a hint never
  sits on the next label. `Field.Row`
  aligns label bottoms and control tops across fields, with hints and errors below their controls (independent stacked fields on the phone).
  Pass a removal button as `end` to align it with the controls, or with the first control on a phone.
  `pair` keeps two fields with short values side by side on the phone too.
  `Field.Swap` (`shown`, `versions`) holds the fields that depend on a `Choice` in one place of one height: the
  dialog keeps its size when the choice changes. The hidden versions keep their text and are out of the form: a
  required field in one holds nothing up, and its value is not sent. Never put it in a `Field.Row` with `end`: put it
  below that row, or the button in a row of its own. The words of a `List` and of the `Bar`
  below it also stand on its edge, such as the shifts to choose from.
  `scroll` names a version whose length is not known before, such as
  a `List` of what was found: it scrolls in the room of the others.
  `Field.Beside`
  holds the fields of a short form, such as a dialog's: their labels stand
  in one column of 132 px beside the controls, which start on one edge,
  and a hint or error stands under its control; a field's `action` stands
  under its label, a `Check` that names itself or a `Field.Row` on the
  controls' edge. It decides by its own width: below 428 px (the phone's
  sheet) the labels stand over their controls. A `Dialog` around it is
  560 px wide by itself. Never a label column of your own. Labels of `Field`
  and `Setting` wrap to at most two lines, breaking a long token only when
  necessary, then end in an ellipsis. The complete label stays the control’s
  name through its native label or `aria-labelledby`. String labels supply
  their full hint. For inline JSX, pass plain text as `labelText` so the hint
  is present on the server too. Short labels keep one 20 px line. A touch
  workspace shows the localized word "Required" beside a `required` field.
  Use `optional` for fields that may stay empty. After a failed save a
  required field can show `error="Required."`.
  Omit `label` (or pass `null`) when the control names itself, such as a consent `Check`: no empty label line or group is added, and its hint or error follows the control.

### UnsavedBar

For mutation outcomes follow [Changes](data.md#changes).

- `createDraft(stored)` and `UnsavedBar`: settings that change stored values.
  The draft holds the form's values against what is stored: `value()`,
  `set(key, value)` from each control, `changes()` (fields that differ; a
  field changed back is no change), `discard()` and `saved(stored, sent)`
  (a field changed while the save ran keeps its change). `UnsavedBar draft
  onSave`, last in the form's `Pane`, is a small white pill at the bottom of
  the pane, there only while something changed: the number in a blue circle
  ("9999+" from five digits), "changes open · Discard · Save". In a pane below
  600 px it is as wide as the pane allows, its buttons stand at its right end
  whatever it counts, and the words wrap between words; below 380 px the
  buttons stand on a line under them. The page goes on behind it to the
  bottom edge of its column. A field nobody uses may lie behind the bar; the
  field with the focus stands whole above it (in a text longer than the
  window the line with the caret), and scrolled to the end so does the last
  field, also in a form a `Canvas` draws. Once somebody scrolls away from
  their field, the page stays there until they write again or go to a field.
  Apart from that nothing moves when the bar comes or goes. The room at the
  end belongs to the pane, or in a `Canvas height="fill"` to the part that
  scrolls in it: give the page no padding for the bar. After a failed save a red
  sign takes the number's place, the reason stands on lines of its own above
  the buttons, and what floats around the bar stands clear of its real height.
  `onSave(value)` stores and resolves with what is stored now, or nothing;
  a save that throws keeps the bar with the reason and "Try again".
  `saveLabel` names a save that takes a step first ("Preview" for a change
  checked in a dialog); `onSave` resolves `false` when the person steps
  back, and the draft stays as it is.
  Escape discards (it asks first when more than one change would go), and
  leaving the page with changes asks first. No footer save `Bar` beside it.
  Changes that are not fields of one form (a list of grants saved as a
  whole) pass `changes={{ count, discard, save }}` instead of `draft` and
  `onSave`; a `save` that throws keeps the bar with the reason. A page that also
  saves by itself reports that save's failure through `changes.failure` (the
  reason, until stored or discarded), not with a toast. With typed
  dates or times pass `changes` too and add `pending()` of
  `createTypedFields` to `count`: the draft does not hold refused text.
  As a `Dialog`'s `foot`, or directly in it (not inside a `<div>` or `<form>`
  of your own), the bar is the foot's own low line, without its card: 44 px
  high, 52 px on a phone and every touch screen (buttons drawn 36 px, 44 px to
  touch), whatever it counts. Never set a height. `idle` is what stands there
  while nothing is open (`idle={<Button onClick={close}>Close</Button>}`), in the
  same height, so the first change and the last discarded one move nothing.
  For that the words of `saveLabel` have to fit beside the number ("Save",
  "Preview", "Review changes"): longer ones take a second row, and the first
  change then moves the dialog. Without `idle` the dialog shows its own, higher
  foot buttons and the foot changes its height. On a page `idle` shows nothing.
  After a failed save the reason stands beside the buttons, or on lines above
  them: the line grows over the end of the content, which scrolls, and neither
  the buttons nor the content move. A dialog of a row or two grows upwards
  instead. The field that has the focus is never covered: the dialog then grows
  down. The dialog's `status` or `footStart`
  stands beside the line, or above it where it does not fit, in every state; so
  does another button in the `foot` (`foot={<><Button>Export</Button><UnsavedBar … /></>}`).
  `onShow` makes the number and its words one button that shows what changes, in
  the page or dialog itself, never in a window above it; after a failed save the
  reason stands in its place. In a dialog Escape is the dialog's, not the bar's:
  ask in `onOpenChange` before open changes are lost.
- `Input`: `value`, `placeholder`, `type`, `icon`, `multiline` (shows
  `rows` lines at least, 3 by default, or the lines of its value from the
  server's page on, and grows with its words up to ten lines, then scrolls;
  with `still` it keeps its `rows` and scrolls inside, for a short note in a
  dialog where nothing may move), `min`, `max`, `onInput`; `label` when it stands without a `Field` (a search).
  `onKeyDown` (Enter to search, Escape to clear; while
  `isComposingKey(event)` from `@k2b/stdlib/browser` is true, Enter
  belongs to the input method and must not search), `ref` (the text field, to focus it), `end` (a symbol or a ghost
  icon button, such as the filter of a search), `disabled` (a grey well
  that takes no input; the browser leaves it out of a sent form),
  `autofocus` (only for the one field a page is for, never in a dialog).
  `align="end"` puts an amount at the end with tabular figures; `end="€"` adds a quiet unit without changing ordinary inputs.
  Use `variant="subtle"` for a value people usually keep. It reads as
  plain text, without a line or a frame; the pointer brings a light
  surface and a pencil, touch always shows the pencil, and focus brings
  the ordinary frame without moving the text. A value too long for its line
  ends with "…" until the field has the focus. It also works
  with `multiline`. A single-line subtle input directly in a table cell fits a dense row
  and shows the cell's tint without a pencil.
  Keep the ordinary field for values people need to enter.
  Use `onCommit` to read the value on native `change`, for example to parse an amount.
  Without a `Field`, use `id` to connect a separate label and `invalid` with
  `describedBy` to point to a separate error.
  `amount` is the one amount of a dialog (a payment's sum): 24 px figures
  at the end of a field of 48 px at every width, the unit (`end="€"`)
  quiet in 18 px; once per dialog, other amounts keep `align="end"`.
  `mono` sets a code value (a key, a token, a secret's name) in the
  monospace font. `type="password"` with `reveal` adds an eye at the end
  that shows the value as text and hides it (one name, `aria-pressed`;
  no spell check, autocorrect or capitals while shown); each field starts
  hidden. Add `mono` when the secret is code.
  A search the server answers takes `name` and `send={{ action, params,
  onSearch }}`: the field is its own GET form, so Enter loads `action`
  with the text and `params` (the rest of the address) also without
  JavaScript; `onSearch` searches in place where JavaScript runs. It keeps
  its place in a head and folds on the phone, and its form is named by
  `label`. Never wrap it in a `<form>` and never put it inside one: forms
  do not nest, and the browser drops the inner one (`describeV2` reports
  both).
  The standard text-field attributes pass through and stand in the
  server's markup, so a password manager reads them before the island
  hydrates: `autocomplete` (`username`, `current-password`,
  `new-password`, `one-time-code`, `off`), `maxLength`, `inputMode` (the
  phone keyboard, such as `numeric` for a code), `spellcheck` and
  `autocapitalize` (`false` and `off` for names, codes and keys). Never set
  them through `ref` after hydration.
- `Select`: `options` (strings or `{ value, label, disabled, description?, meta? }`), `value`,
  `onChange`, `placeholder`, `disabled` (a grey well, the value still
  shown, while it cannot be changed). A single chosen label wraps. Addresses keep their start and domain.
  Use `variant="subtle"` to show a settled choice as plain text beside its
  arrow until focus or opening. Directly in a table cell it fits a dense row on one line.
  An option leads with an `icon`, the dot of a `color` or a `face` (an avatar
  or a mark), in the list and in the closed field. It can show a quiet
  `description` under its label and short `meta` at the end, like a menu
  entry; both are announced as its description. The chosen value and
  typeahead use only the label. `id` addresses the visible trigger and
  survives lazy loading. `DateInput id` addresses its text input, and
  `Choice id` its visible radio or checkbox group. Field labels and
  feedback keep naming them.
  The page carries its trigger and
  form input; the list's code loads when someone first reaches for it,
  and their first press or key is carried out then. With `multiple`,
  `value` and `onChange` hold a list: the field is one line of the chosen
  words in the options' order, the list stays open while someone picks,
  and a form gets one entry per value.
- `Select` with a search: the one way to choose people, groups or any
  other entry of a long list in a form. With `multiple` each chosen value
  is a chip in the field, with its face or on its `color`, and its remove
  button. Three shapes: `load(query, { signal, limit })` asks the server,
  which filters and limits (`limit` is one more than the list shows). It is
  a search, not a list: a magnifier leads the field, nothing opens before
  the first letter, a choice closes the list. `search` with `options` is a
  list the page has (tags): the arrow, the list opens at once, typing
  narrows it, with `multiple` it stays open. `openOnFocus` with either is
  for a set people know, such as the people and tags of one space: the list
  opens as soon as someone enters the field, `load` brings its first page
  for the empty text, and the arrow takes the place of the magnifier.
  `placeholder` is required and says what is searched ("Search people").
  `known` names the chosen values for the first picture, `resolve` finds
  missing names, `limit` (8, with `options` 50, at most 50) and `minChars` (1) shape the
  search, and `noResults` is the one line of an empty list ("Nobody
  found"). One value uses `""` for none and has a clear button unless its
  `Field` is `required`. Never put a `Lookup` into a `Field` or a dialog's
  form: its open list takes the room of ten rows.
- `Picker` edits several values where they stand on the page. Its children
  show the current value on the button. Give it a `label`, `placeholder`,
  `noResults`, an array of IDs as `value` and an `onChange` that updates
  that array. Each press toggles one entry and keeps the list open. Use
  `options` for a local list or the same `load`, `known`, `resolve` and
  `limit` as a searching Select. Opening calls `load` with an empty query.
- How a press chooses in `Select` with a search, `Picker`, `Lookup`,
  `Combobox` and `TagsInput`; a page adds nothing to it. The mouse shows
  which row it is on. A press takes the row it began on: the list
  keeps its rows while the button or a finger is down. For half a second a
  press in the same place belongs to the row just taken, or to the chip just
  removed, so a double click counts once; a press on another row counts at
  once, however near it is. Only a row that came to its place less than
  200 ms ago takes no press, because nobody can have seen it there.
  The keys, except in `Lookup`, whose own section describes them: typing and
  the arrow keys mark a row with a ring, and Enter takes only that one. After
  a press no row has the ring, so Enter changes nothing, and the arrow
  keys go on from the pressed row. Where the list starts over (after a
  search, and in `TagsInput` after every choice), the arrow keys start at its
  top. While the list still shows the matches of an earlier text, it is
  `aria-busy` and Enter chooses none of them: it asks for the typed text at
  once, and the next Enter chooses. A `Combobox` that takes any text takes
  the typed one instead. A press still takes the row a person sees. Only a
  long `Select` without `search` marks the row that a search found, and goes
  on from it.
  After a choice:
  - `Select` with a search closes its list. With several values, a list of
    `options` and one with `openOnFocus` stay open instead: the text is
    emptied and the list starts over. With `load` the old rows stay until its
    first page is there again.
  - `Picker` keeps its list open and starts over in the same way.
  - `Lookup` keeps its text and its rows. The chosen ones stand first after
    the next search.
  - `Combobox` closes its list, and the old suggestions are gone. The arrow
    down searches for the chosen name. The same holds when the text goes back
    to its last value, or when the app sets another one while nobody types.
  - `TagsInput` keeps its list open. After typed text the list starts over
    without the value just taken. Without typed text its row stays, with a
    tick, until the next key.

  A press can take a row of an earlier answer while the next search runs. So
  `onChange` can bring a value of an earlier answer: a `load` that keeps
  more than the value, such as a whole person, adds to what it kept and
  never replaces it.
- `Combobox`: a free text with suggestions while typing (a maker, a
  brand): `value` (the text), `onChange(text, item?)` (on typing, on a
  chosen suggestion with its item, `""` on "Clear"), `load` (the
  `LookupLoad` of `Lookup`, same timing and states), `allowCustom`
  (default; `false` takes only a suggestion, a text no one chose goes
  back to the last one), `minChars` (1), `limit` (8, at most 50),
  `placeholder`, `name`, `label`, `disabled`. The focus stays in the
  field (`aria-activedescendant`); Enter or a press takes a suggestion,
  Escape closes suggestions first. With the list closed, Escape restores
  the last accepted value. Leaving accepts free text only when `allowCustom`
  permits it. Set `allowCustom={false}` to require a suggestion.
- `TagsInput`: several short values as chips in one field (domains,
  server addresses): `value`, `onChange`, `suggestions` (values to pick
  while typing; any other text is taken on Enter), `placeholder`,
  `disabled`. Backspace in the empty field takes the last chip back.
  Long values wrap inside their chip, leaving its remove button visible.
  Add `onDone` for a check inside the field. A press adds the typed
  value through `onChange` and leaves the field open. Only an empty
  draft finishes the edit. Set `disabled` while saving. A plain tag stays
  in the input until it appears in `value`, ready to retry if saving fails.
- `ImageInput`: one image: `value` (its address), `onChange` (the new
  address, or `null` when removed), `transform` (file to address; by
  default a square picture as a data URL; upload and return a URL for
  large files), `accept`, `round` (a person's picture), `disabled`. A
  dropped or pasted file counts as chosen.
- `FileDrop`: a place to drop or pick files of any kind, such as in an
  attach dialog: `onFiles(files)`, `onReject(files)` (what `accept` or
  `maxSize` ruled out), `accept`, `maxSize`, `single` (one file; several by
  default), `hint` ("up to 50 MB per file"), `disabled`. A thin dashed edge on
  the text edges: "Drag files here" and "or choose files ·
  hint"; dragged files turn the edge whole in the app's colour and say
  "Drop to attach". On a touch screen it is the framed "Choose
  files" and the hint. `choose` (an app's own chooser, such as Cloud's
  `chooseFiles` for this device or another app) takes the place of the
  device's file dialog: its files pass `accept`, `maxSize` and `single` as
  picked ones do, a cancel (`[]`) changes nothing, a second press while it
  runs asks nothing, and a rejection says "Files could not be
  loaded." in place of the hint until the next choice (an app that can say
  more says it itself).

### FileDropTarget

- `FileDropTarget` lets the whole page take files
  (`label`, `onFiles`, `onReject`, `accept`, `disabled`, `folders`), such as a note
  that inserts them at the caret; only while files are dragged over the
  window its place (the nearest positioned part) shows a dashed edge with
  `label` in a pill. A drop on a `FileDrop` goes to no target; of two
  targets the innermost that may take it does, before anything inside its
  place hears the drop (an editor such as CodeMirror never reads the files
  as text); one that is disabled, inert
  or behind a modal dialog takes nothing. Escape, a drag that ends
  elsewhere or leaves the window, and a hidden page end the edge. With
  `folders: { maxEntries, onTooMany? }` it takes whole folders: their files
  come to `onFiles` as a folder picked with the device's dialog gives them
  (each with its path from the drop in `webkitRelativePath`), and its second
  argument names every folder of the drop, the empty ones too, and the
  entries the browser could not read. `maxEntries` (files and folders
  together) comes from the app's own budget, such as what one upload may
  hold; a drop with more takes nothing and calls `onTooMany`.
- `Slider`: a number on a range: `value`, `onChange` (every step),
  `onCommit` (the drag or key press ended: save here), `min`, `max`,
  `step`, `format` (`Intl.NumberFormat` options, such as percent),
  `disabled`. The number reads at the end. The track is filled from its
  start to the thumb. Where 0 lies between `min` and `max`, it is filled
  from 0 to the thumb instead, to either side, and 0 shows no fill. With `resetValue`, a double-click
  on the track or thumb restores that value. Pass the current item's
  setting so the reset follows the item as people switch between them.
- `QrScanner` requests camera access on mount. Mount it after the person
  chooses to scan and unmount it when the dialog closes. `onResult(text)`
  receives untrusted text. Return true to accept it and stop the camera,
  false to reject it and keep scanning. The app checks ticket validity
  and reuse. `onStop` closes the scanner on page exit or lost visibility.
  Handle `onError` with a retry and manual entry. The reasons are
  `denied`, `no-camera`, `in-use` and `unavailable`. Pass `instructions`
  to name what to scan. In v2, set `error` to a short correction after
  rejecting a code. It takes the place of the instructions and leaves
  the camera running. Never log the result or a picture.
- `SignatureInput` takes `value: SignatureValue | null` and `onChange`.
  Put it in a `Field` for its label, required state and error. The pen
  opens a full-screen dialog. The entire surface takes strokes, including
  the space above and below the guide. Done replaces the field value.
  Cancel keeps the previous value. The separate name dialog offers a
  keyboard alternative unless `allowTyped={false}`. Use `readOnly` for the
  accepted preview or `disabled` while saving. Only a named field adds
  the serialized value to form data. Use `parseSignature` at a trust
  boundary and `signatureToPng` for a raster copy of a drawing.
  Confirm the document separately. Discard its signature on a version
  change and unmount the field when the visit ends, including on loss of
  visibility in a protected session. A signature alone proves no identity.
- `IconInput` in a `Field` or `Setting` selects one Tabler icon by name.
  It sends its full class, such as `"ti ti-book"`, to `onChange`. Clearing
  sends `null`. Set `clearable={false}` to keep a choice. It suggests 338
  icons with German and English words; the search also finds every other
  icon of the font, and "All icons" opens the whole list in the same
  window. `recent` takes the classes chosen last, the newest first, for one
  line above the suggestions; the application stores them.
  Pass `options={[{ value: "book", label: "Book", icon: "ti ti-book" }]}`
  for a smaller set that keeps the application's exact values. A phone
  opens a sheet. Search, arrow keys and Enter work in either layout.
  In a `Popover` the picker takes the place of the content, with an arrow
  back, and no second window opens. Set nothing for it.
- `IconPicker`: the same picker without a field, for a panel of your own,
  such as a tab beside an `EmojiPicker`: `value`, `onPick(value)` with the
  full class, `recent`. It fills its container (at least 320 px) and
  closes nothing: close the panel in `onPick`, and move the focus to its
  search when the panel opens. Escape leads back from "All icons", then
  clears the search; only the next one reaches your panel.
- A server checks a chosen icon with `isIconName("book")` from
  `@k2b/ui/icon-names`. It takes the bare name, without `ti ti-`.
- `ColorInput`: a colour as `#rrggbb`: `value`, `onChange`, `onCommit`,
  `swatches` (presets), `disabled`. Without `swatches`: a round swatch and
  the code. With them: the row, and a palette button at its end. The picker
  has a wheel, the code (any CSS colour typed in), RGB or HSL, and the
  eyedropper where the browser has one. `onChange` on every step,
  `onCommit` once per drag, held key or typed colour: save there.
  In a `Popover` the picker behaves as that of `IconInput`.
  In a narrow inspector, `compact` makes the swatches smaller. Add `none`
  for an empty swatch that sends `""`. Use `custom={false}` to omit the
  palette button.
  `opacity`: the picker sets it too, and the value is `#rrggbbaa` below
  100 %. `onGradientChange` with `gradient={{ to, angle }}`: the colour may
  be a gradient; `value` stays its first colour, and `undefined` means one
  colour. `button="dot"`, or `"ring"` for the colour of a line: one round
  button for a toolbar or a cell; `label` names it, a word as its content
  stands beside it. With `custom={false}`, `opacity` has no control, and a
  gradient takes both colours from `swatches` and needs `button`.
  A box of your own in a chosen colour: `boxTones(color, gradient)` gives
  `{ light, dark }`, each `{ background, text }` with 4.5:1.
  `custom={false}`: the colour is one of `swatches` (a space's colour):
  only the row of square swatches (22 px, 6 px apart), after `preview` (what the colour marks,
  tinted by the caller: `<Mark icon="folder" color={value} />`), named by its field, one Tab stop, the arrows
  move and Enter or Space picks, the chosen one carries its ring. A swatch
  that is a palette tone (`dataColorTones[name].light`) is named by its
  colour ("Emerald") with that name as its tip and drawn in its light step
  on a dark page; an own colour brings its name as `{ value, label }`.
- `DangerZone`: `label`, `items: { title, text, action }[]`; the deeds of a
  settings page that cannot be taken back, framed at its end with a thin
  edge in the colour of wrong, a row per deed, its button in that colour at
  the end (the words wrap beside it on the phone); its frame ends its
  section, which draws no line under it. Ask with
  `Dialog.confirm` before the deed acts.
- `CodeInput`: a one-time or pairing code, a box per character: `value`,
  `onInput`, `onComplete` (the last box filled), `length` (6),
  `characters` (`digits` or `alphanumeric`), `autocomplete`
  (`one-time-code` by default; `off` for a code shown on another device),
  `disabled`.
- `CodeField`: code or a query to write, in mono with line numbers: `value`
  (the text, also the server's; line ends count as "\n", every offset is
  one in that text), `onInput(value, caret, { composing })` (`composing`
  while an input method is not done; once more without it at the end),
  `onCaret({ line, column })` (from 1, an emoji is one character),
  `readOnly`, `rows` (3) and `maxRows` (18, then it scrolls), `markedLine`
  (from 1, its number in the colour of wrong), `describedBy`, `ref`
  (`focus`, `setSelection`, `replace(from, to, text)`, which types as a key
  does, so undo takes it back). In a `Field` it takes its `name` and
  `required`.
  `line(text, index)` draws each line, its words in `CodeField.Token`
  (`kind`: `keyword`, `function`, `string`, `number`, `comment`,
  `operator`, `table` for a table's name in green; `mistake` for a wavy
  line); a drawing keeps every letter's width. `foot` is a row inside the
  frame under the lines (its last part at the end), such as "Read only" and
  the caret's place. `plain` drops the frame (edge, corners, outer ring) so
  the field fills its place edge to edge and the place draws the lines;
  the caret then shows the focus, without a ring around the place, and a
  wrong field has a 1 px line inside in the colour of an error. `popup: { at, content, active, foot }` stands under the
  line of `at`, at its column, and holds `CodeField.Option`s (`id`, `label`,
  `icon`, `detail`, `active`, `onChoose`); `foot` is a line under the
  choices that describes the list. The focus stays in the field. `onKeyDown` sees every key
  first (not while an IME composes): `preventDefault` keeps it from the
  field. Tab types `tabInserts` (two spaces); Escape, then Tab leaves. No
  wrap on a desktop; below 1024 px the lines wrap, a number at the top of
  its line. Code reads from the left also on a page that reads from the
  right.
- `DateInput`: `value` (a `YYYY-MM-DD` key, or as the locale
  writes it), `onInput` (a date key, "" when emptied), `placeholder`. Typed
  text ("today", "+3") applies on Enter or leaving the field;
  the calendar symbol opens `DatePicker` below the field and has no frame of
  its own. A form gets the date key under `name`; an invalid date marks the
  field and makes the form invalid. `timeZone` says which day "today" is
  ("UTC" by default); give the same zone on the server and in the island.
  A button that sets the `value` calls `reset()` of the `ref`
  (`TypedFieldHandle`, also on `TimeInput` and `DateTimeInput`): the field
  cannot see that the value is the one it had, and would keep refused text.
- `TimeInput`: a time of day with the metrics of `Input`: `value` ("HH:MM"
  on the 24-hour clock, "" for none), `onInput` ("HH:MM", "" when
  emptied), `placeholder`, `name`, `label`, `disabled`. Typed as people
  write it ("9", "930", "9:30", "14 :00", "2:30 pm"), it applies on Enter or
  leaving the field and shows as the locale writes it; Up and Down move it
  by `step` minutes (15) on their grid. `dayEnd` lets an end of a span take
  "24" as the midnight that ends the day ("24:00"). Text that is no time
  marks the field and makes the form invalid; the value stays as it was.
- `DateTimeInput`: a moment as a day and a time side by side under one
  label (`DateInput` and `TimeInput`, also on the phone): `value` and
  `onInput` as "YYYY-MM-DDTHH:MM" ("" while a part is missing; the other
  part stays), `timeZone` (which day is "today"), `name`, `label`. The
  field's label names the pair; "Day" and "Time" name its parts. With only
  one part a `<form>` is not sent and `createTypedFields().check()` returns
  `false`: the field asks for the other part. Only "" with both parts empty
  means "no moment", so ask before you store it.
  `timeOptional` is for a deadline: a day alone is a value too
  ("YYYY-MM-DD"), and the empty time says "Time".
- `Presets`: three to five usual values as quiet buttons under the one
  control they fill, inside its `Field`: `label` (names the group),
  `options: { value, label }[]`, `value` (the one the control holds now, it
  stays marked), `onPick`, and the control as `children`. "Today, Tomorrow"
  under a `DateTimeInput`, "30 min, 1 h" under a number. The control stays
  the place for any other value. The error of the field stands under them.
  A press replaces refused text of a date or time field by itself; write
  that field as the child, not as an element made before.

### PeriodPanel

- `PeriodPicker` shows a period as a filter pill. `PeriodPanel` takes the
  picker props and a required `trigger` render function. Pass `label`,
  `value` and `onChange`. Optional `presets` and `onRemove` supply choices
  and removal. Pair `open` with `onOpenChange` for controlled operation.
  Use `possible` to disable Apply for a period the query cannot accept.
  The draft stays local until Apply. See
  [periods](list-queries.md#periods) and the [invoice recipe](../recipes/period-picker.tsx).
- `DatePicker`: one month of days to pick from (a calendar grid: arrows,
  PageUp/PageDown, Home/End, Enter; the locale's month names and first day of
  the week; six weeks, so its height never changes). `value`, `onPick`,
  `min`, `max`, `timeZone` (which day is today), `label`, `error`,
  `onClear` ("Clear"), `autoFocus`; `time` adds the ui-sdk time input: hour
  and minute as spinbuttons in the locale's clock (24 hours in German, AM/PM
  in American English; typing, arrows, Backspace; never the browser's time
  field), applied
  with "Apply"; `defaultTime` is the time a chosen day starts with ("00:00"). `view="weeks"` (with a required `min`, usually today) shows six
  weeks from the week of `min` as one grid instead of whole months, for a moment ahead ("Later", an
  expiry): one row per week over the ends of months, the 1st shows the
  month's short name, keys move the weeks, the arrows by six. Use it inside a
  popover or sheet; a form field is `DateInput`.
- `Check`: `label`, `checked` (`true`, `false`, `"mixed"`), `switch`,
  `labelHidden` (words for assistive technology only, no gap, as wide as the mark),
  `onChange`, `disabled` (dimmed), `description` (a quiet line under the
  words, such as what turning it on does; it describes the box and is no
  part of its name).
  A Field's `error` describes the Check and marks its input invalid, with a red box border until the error clears.
- `Choice`: a few visible options, one chosen: `name`, `options`, `value`,
  `label`, `onChange`, `disabled` (every option dimmed). With a `label` and no `Field` around it, it shows
  that label as a field of its own; inside a `Field` the field's label is
  its question. An option takes `meta` (a quiet line under its words, a
  string, or `{ icon?, strong, text? }` where people should notice what is
  different), `end` (`{ text, meta? }`: an amount people compare, at the
  option's end, below the words in every option as soon as one has no
  room; not with a `picture`) and `unavailable` (why this one option cannot
  be chosen: dimmed, the reason under its words). These hold text only, and
  a row of `inline` chips shows none of them. An option with an `end`,
  an `unavailable` or a stronger `meta` has the type
  `ChoiceDetailedOption`, which `inline` refuses. Cards stand one per row
  where two have no room for their amounts. A chosen option that
  becomes `unavailable` stays chosen: `onChange` is not called, with
  `multiple` its arrays keep the value, and a form does not send it, so
  read a missing entry as unchanged. `multiple` chooses several (boxes); `inline` shows
  a few short options as one row of 36 px chips to press, one or with
  `multiple` several, such as the days
  of a week, a chosen one in the accent (tint and edge): each option can give a `short` form
  ("Mon") while its `label` ("Monday") names it. The row wraps on a narrow
  column; with `wide` it is one line that fills the width in equal parts.
  The chips stay points or checkboxes for keys, forms and assistive
  technology. `cards` (one to choose) shows options that need a line each
  to tell them apart, such as the template of a new base, as cards two to
  a row: an option adds `mark` (`{ icon, color }`, 28 px) and `meta` (a
  quiet line that wraps, never cut; where an option below can change that line,
  the other line goes in `reserve`, so the card keeps its height); the point stands at the card's end and
  the chosen card has the accent's edge. On the phone the cards are one
  list of 56 px rows, the chosen row tinted. They stay radio points: one Tab
  stop, arrows move, the form sends the value. An option's `picture`
  (instead of `mark`, on every option or on none) stands above the words:
  two or three cards share a line in a `wide` dialog, four stand two by
  two, on the phone they stand below each other. When to use one: skill
  `cloud-ui`, "Choices in a dialog".
  A Field's `error` also describes each Choice input and marks its checkbox or radio invalid, with a red border until the error clears.
- `Picture`: the shapes of such a picture for `Choice` and `TileButton`,
  written one after the other, no CSS: `Sign` (`icon`, `color`, `corner`),
  `Arrow` (`from` the side that takes the first step; carries its children),
  `Gap` (`dotted`), `Row`, `Faces` (`people`), `Bubble`, `House`, `Lines`,
  `Sheet`, `Value`, `Seal` (`icon`, `tone`), `Page` (`shows`), `Phone`,
  `Monitor`, `Day` (`text`, `state`, `tone`), `File` (`state`), `View`
  (`kind`).
- `SegmentedControl`: two to five short values side by side on one grey
  track, the chosen one raised in white, the only control with a shadow
  (a format, a unit): `options: { value, label, icon? }[]`,
  `value`, `onChange`, `name`, `label`, `disabled`. A value, never a way
  between views (`Tabs`). One Tab stop, arrows move and choose; no value
  moves, and the white field glides to the new one (180 ms; at once with
  reduced motion; nothing moves unless a person chooses). A control an app
  draws itself from `--k2-seg-*` takes `ref={segmentedGlide}` from `@k2b/ui`. Words too long for their place end with "…" and a tip. As wide as
  its values; a `Field` names it.
  With `href` on every option each value is a link to its own address,
  the chosen one current (no script; reload keeps it); `wide` fills the
  whole width, each value as wide as its words and the rest shared in equal
  parts, such as the kind of account above a sign-in.
- `Rating`: stars from 1 to 5 as one radio group: `value`, `onChange`,
  `name`, `label` (as for `Choice`), `disabled`. One Tab stop, arrows move
  and choose, Space and Enter choose; each star is named "3 of 5
  Sternen", 56 px high and at least 44 px wide. `required`, hint and error
  come from its `Field`. `readOnly` with `value` (an average such as 4.2
  fills part of a star) shows a given rating as small stars in a line.

## Components

- `Code`: `label`, `children` (the text, one line or several), `copy?`
  (`{ text, label }` for another text than the code, such as a command
  beside its output, or `false`), `terminal?: { rows }` (a program's output:
  dark, `rows` lines high, scrolling), `onCopy?: (copied) => void` (for the
  app's own state: `true` when the clipboard took the text, `false` when it
  refused it; once per press, when the clipboard has answered; a copy that a
  later press overtook, or that answers after the block went away, calls
  nothing). A command or a line of code in
  monospace with its copy button at the top right. Words break between
  words only: a path, an address or a flag stays whole, a word wider than
  the line scrolls the block sideways; a wrapped line goes on 2ch further
  in. Where the text goes on beyond an edge (right, below), that edge
  fades. After a copy the button shows a tick (a warning when it failed)
  for two seconds and is named "Copied"/"Not copied" as its hint;
  assistive technology hears it; nothing floats, nothing moves. Its text
  takes the keys (a ring on the block). Not a code to compare at a glance
  (`CodeFigure`), not a token in a list of values (a `Facts` item with
  `mono` and `copy`).
- `Kbd`: `keys` (plus-separated: `mod+k`, `escape`); `mod` is Command on
  an Apple keyboard and Ctrl elsewhere. A shortcut outside a `Menu`.
- `Disclosure`: `title`, `open`, `onOpenChange`, children. Something that
  opens in place, such as an answer: a 44 px row with a chevron; its
  content exists only while it is open. `inline` makes it a section that
  folds: the title is a section head with the chevron beside it. In a form it
  leaves the content edge to a `Band` of fields; in a detail column (a side
  pane, a port) it stands on the column's edge and its chevron shows on hover
  and keyboard focus only, on touch always.
- `Lightbox` previews images, media, PDFs, CSV, TSV and XLSX files.
  Follow [preview geometry](#preview).
  Import the component and its item, action, fact and props types from
  `@k2b/ui/v2`. Include `@k2b/ui/v2.css` even on a page using the full stylesheet.
  Pass `items`, `index`, `onIndexChange`, `onClose` and `renderers` for a
  full-screen viewer. In a touch workspace a photo uses the whole viewport.
  Swipe, use the arrows or tap the counter to pick a picture. Zooming in
  changes a drag to panning. A single picture has no paging controls.
  Metadata, file actions and embedded viewers keep the full file header.
  The head is one flat line: the type icon and
  the file name (it opens the file list and carries `meta` as its hint),
  the tools in the middle and the commands as icon buttons at the end.
  One panel on the right, at the same place for every file, holds the pages
  of a PDF, the sheets of a workbook, the settings of a CSV file and the
  details of every file. Its button in the head and the key `i` toggle it, and
  the person's choice holds until the viewer closes. It is open at first in a
  viewer wider than 1120 px and closed in an embedded one; up to 880 px it
  comes from below. Do not build a second place for such facts: pass `facts`
  on the item (`label`, `value`, `icon`), such as who changed the file and
  when, in the person's language and time zone and only what they may see.
  The viewer adds kind, size and measure itself.
  On a phone and in a pane the tools stand on a strip of their own below.
  The "…" menu lists `item.actions` with their labels at any width and
  closes when one is chosen, so confirm its result with a toast. Set
  `danger: true` on an action that destroys something: red, last, set
  apart by space. An action with the icon `ti ti-external-link` replaces Open
  in new tab. Set `newTab: false` on an item its server only offers as a download
  and `print: false` on one without a print command; both remove a command and
  replace no permission check.
  In a pane with a height, pass `embedded`, `items`
  and `renderers`. Use `initialPages="open"` or `"closed"` for the
  panel at first or `initialFit="page"` for the whole page. A pane expands and
  restores without reloading. Use stable items and forward abort signals.
  For a file that is made again while it shows, such as a draft, pass a new
  item per version with the same `stateOf`, an identity no other file has.
  The page, place, scale and rotation stay until the newer version is drawn.
  Pass the item as soon as the work on the version starts and let its `src`
  wait for it, so the viewer shows the wait and a failure. `onShown` tells
  which item stands in the viewer now, of every kind, also `content` and a file
  without a preview. It passes `undefined` after a failure and while another
  file or a version of another kind loads.
  In a column, dialog, panel, tab or unfolded result that names the file,
  reserve its height and add `compact`. Keep square edges and one strip of
  tools below, between two lines. Put **Open large preview** with
  `arrows-maximize` in the surrounding head. Use the same action for
  `onOpen` on a fitted picture. `compact` has no panel. `onPageChange` and the
  item's `page` carry the page of a PDF from one view to the other.
  Serve the PDF engine, worker, and decoder modules emitted by the bundler
  with the app. A scan can contain up to 36 million pixels per image.
  For larger images the viewer offers the original PDF in a new tab.
  Pass `downloadUrl` or `onDownload` to offer a download as well.
  For text, Markdown and code, pass `renderers={lightboxRenderers}` from
  `@k2b/ui` and include `@k2b/ui/global.css` alongside `@k2b/ui/v2.css`.
  Set `class="k2b-ui"` on the page body or a container around the viewer.
  With `v2.css` alone, pass `renderers={null}`.
  In a touch `Workspace`, a standalone picture fills the available stage.
  Supply a `thumbnail` per item for direct selection on a wide screen.
  The counter also opens the full list of pictures. A horizontal swipe
  changes pictures at the initial scale and pans a zoomed picture.
  File actions, metadata and embedded views keep the file header.
- `CodeFigure`: `value`, `label`, `group?` (signs per group, 3 by default).
  A code a person compares with another screen or types elsewhere, such as
  the code a sign-in by app shows on both devices: large, monospaced, in
  groups. Assistive technology reads it sign by sign after `label`. Not for
  secrets; a code that arrives later stands in a `role="status"` region.
- `NavTitle` renders the app mark, name, and actions at the top of a
  sidebar that already owns its navigation tree. It takes the same
  `title`, `icon`, `actions`, and `primary` as `Nav`. When the sidebar
  uses `Nav`, the title is already there.
- `Nav`: `title`, `icon`, `search?`, `switcher?`, `primary?`, `groups: { label?, action?, items }[]`, `list?`, `phone?`, `foot`.
  Compact on every app: entries 32 px high and
  2 px apart, 8 px from the column's edges, a 16 px symbol in the muted ink
  10 px in and 10 px before the words. Indent each level by 16 px.
  Give group labels 14 px above and 6 px below. The first gets 4 px
  under the head. The app mark is 24 px. A coarse
  pointer keeps 4 px between entries; the phone shows the platform's menu.
  `switcher` holds the container the page works in (a base) with its way to
  switch, a `Menu` with its words in a `Canvas`: under the name, 12 px under
  the app's mark and 8 px over the first entry, as wide as the entries.
  `search` (`{ label, value, onInput, onKeyDown? }`) stands under the name,
  across the column; `primary` (an `Action`, such as "New chat") is an
  icon button at the end of the name's row, its label its name and tooltip;
  see [creation](rules.md#before-building-a-screen).
  The sidebar narrows to symbols only with `Workspace
  collapsible={navRail}`
  (a fold then needs an `icon`). `list` holds the app's own rows after the groups (a `List` of
  `Row`s, such as conversations): made once, like the other parts of a
  frame, they reach the column's edges and scroll on their own above the
  foot; virtualize a long list. Its rows part with a line from their text
  on (not under the lead), and a row keeps its title on one line and its
  second line on at most two, cut with "…". With `phone: "page"` the list with the
  search is the phone's page while no pane is open beside it; the title,
  the groups and the foot are then in the platform's menu, and any pane
  that opens (a detail or a page of its own) is the page in its place.
  A group has no description line or worded action. Its `action` is one
  quiet icon button with its label as tooltip, or `{ label, items }`: a "…"
  with the group's deeds ("New mailbox", "Deleted mailboxes").
  An item uses `label`, `icon`, `href` or `onClick`, `current` and optional
  `hint` (a quiet description below the label, also visible on a closed
  fold and in the drawer). Keep it out of `spokenLabel`. The hint supplies
  `aria-describedby`. Use `spokenLabel` to clarify an ambiguous name,
  starting with the visible words. Use `menu` for actions such as Pin and
  Hide. Its trigger appears on hover or focus and stays in the Tab order.
  Other options include
  `nested`, `dot` (`"ok"` for something new, drawn green, `"warn"`/`"bad"` for a
  problem there, `"running"` for work that runs now: a small turning mark
  in the dot's place that says "Active"), `color` (the place's data colour:
  its symbol becomes its `Mark`, the same as in its rows and on its card),
  `drop: navDrop({ accepts?, onDrop })` (the place takes a `Row drag`: while
  a row it accepts is over it, it shows the blue of a selection with its
  edge, and `onDrop` gets the row's `data`; a mail onto a folder; a place
  that refuses stays as it is. `navDrop` brings its code along, as
  `navTree` does, so a `Nav` that takes nothing loads none of it),
  `face: navFace(person)` (a person's place, such as their mailbox, leads
  with their face, 20 px, instead of its symbol; its own module too).
  A fold has `items` and no destination. Give it an `icon` for a rail.
  It starts open for a current
  descendant at any depth, or with `open` on the folding item, in server
  markup too. A manual close lasts
  through model refreshes until navigation makes another descendant
  current; unrelated folds keep their visit state, with no persisted state
  between visits. Show the active descendant in the mockup (look "Long
  navigation"); keep what is folded the same on each page.
  A group with `tree` in place of `items` holds places in levels (the
  folders of a drive, the pages of a notebook): `tree: navTree({ label, items,
  current?, stickyRoots?, expanded?, onExpandedChange?, load?, more?, loadMore? })`
  (`navTree` brings the tree's code along, so a `Nav` without a tree loads none of it), each
  place a `NavTreeNode`. Its `href` is optional. Without a destination
  it only folds its children. Pass `key`, `label`, optional `icon`,
  `onNavigate`, `dot`, `children` (loaded so far), `branch` (children that
  load on the first open through `load(key, { signal })`), `more` (`true`
  or a count: a last entry "Load more" calls `loadMore(key | null)`),
  `menu` (a "…" under the pointer, a right-click, Shift+F10). A press on a
  place opens its page; the arrow, Right and Left fold it without leaving
  the page. The way to `current` stands open (also when `current` changes);
  give the loaded nodes down to it. Use `stickyRoots: true` to keep each top-level name visible as its descendants scroll. The tree is one Tab stop and scrolls on
  its own in the sidebar; levels step 12 px in, at most six steps.

### NavQuota

Use `quota={<NavQuota label="Storage" value={38} of={100} text="38 of 100 GB" />}`.
`label` and `text` are strings. `value` and `of` are numbers.

### Tabs

- `Tabs`: `label`, `items: { label, icon?, count?, endIcon?, iconLabel?, href?, onClick?,
  current?, menu? }[]`. In a head `Bar start` they share the bar with actions; as a `Pane`
  head they are their own 44 px bar. In a `Pane`'s `status` (the areas of an open entry) they
  are 44 px high too, on the text edge, their words centred. `menu` takes the entries of a `Menu`:
  the tab ("More +8") opens the views that have no tab of their own; it
  stands at the end and its `count` counts its own entries. A tab is never
  cut: one without room hides whole and joins that menu (and its count),
  opening from there as it does as a tab; without a menu tab a tab "More"
  holds them. The first tab hides too where it has no room. The open tab
  stays: where it would hide, it stands right after the tabs that leave it
  room; only without room even for it does the menu tab stand for it, marked
  as open. The 2 px line uses the app's readable ink in each theme, with the
  original blue as fallback without an app colour. A tab that holds the
  focus and hides hands it to the menu tab,
  and a "More" that goes hands it to the last tab. Known: while tabs hide, the
  menu tab stands at the end of the room the tabs measure, so a wider gap
  than between the tabs may stand before it. For a tab that leads
  to another page, the design default is `endIcon: "arrow-up-right"` with
  `iconLabel: "opens another page"`; choose another `endIcon` (such as
  `"external-link"`) when the arrow already has a domain meaning:
  a symbol in the label's colour after the label and count, also in its menu entry; without
  `iconLabel` it is decorative. The app supplies the words in its language;
  `icon` keeps its leading place and `href` alone adds nothing. The arrow
  is a skill default to pass explicitly, not an automatic API default.
  For mixed section and link tabs, the views go in `items` and the links in
  `links`: `Overview · History | Related record ↗ · Source ↗`. `Tabs` draws
  one quiet line before the first link, with the tabs' gap on each side (24 px;
  20 px below 1024 px, where tabs share a `Bar` with actions);
  without room the links hide first, and "More" parts them from hidden views
  with a line too. A focused link's mark lies under its words, not under the
  line; with forced colors every tab shows a 2 px outline instead. Keep one horizontal head and use `href` for links,
  `onClick` only for an in-place switch. Do not add a divider tab or
  wrapper CSS in a port.
- `StatusRow`: `href` and `onNavigate` make the lead a quiet “›” target;
  a lead with `status` stays plain. A fact's `href` links its value, named by the
  complete fact. Facts that wrap out of sight leave the tab order after
  mount. Omit links for state words or targets already shown on this page.
  `lead` (the one statement, "Synced 09:42", not a
  [count](rules.md#numbers-above-a-list); cut with "…"
  first where it does not fit, its whole words as a hint on hover),
  `status` (`ok`, `warn`, `bad`: the sign of the state before the lead in
  its colour, a check, a circle with "!", a triangle; the lead says it in
  words), `loading` (results
  refresh in place: `true` turns a quiet mark after the lead; pass `false`
  while idle so its 16 px stay reserved and nothing moves; leave it out where
  the row never refreshes), `facts: { before?, value?, after?, href?, onNavigate? }[]` (they
  share the room before the filters with the lead, each up to its own width:
  beside a short lead they take the rest, beside a long lead they keep their
  width and the lead is cut; where both are long the lead keeps 40 % and the
  later figures give way whole, so the filters keep their words; below
  600 px (the phone, a list beside its detail) the lead comes first: it
  stands whole where the row holds it and the figures take what it leaves,
  in the row's one line, whole; put what must stay in `lead`),
  `marks` (tinted chips of the statement, an exception such as
  `<Chip status="bad">1 without access</Chip>`: after the lead, they keep their
  width while the lead is cut, stay on the phone, and give way whole only
  where about a word of the lead no longer fits; a chip that must never leave
  belongs in `lead`; chips only, no buttons, as a chip that gave way still
  takes the focus; `cond && <Chip>New</Chip>` is fine, `false` draws nothing),
  `select: { label, checked?, onChange? }` (select-all box), `filters` (end:
  `ListOrder` with the sort and the grouping of a list query, or a quiet
  `Button variant="ghost" menu`, each with an `icon`; below 600 px of row
  they keep only their symbols, the words stay their names; on the phone
  they stay in the row, and what has no room folds into one "+n" menu; a
  `Spark` there gives way before a word of the lead is cut for it),
  `shortcuts: { keys, label }[]` (the column's keys at the end of the
  statement, before the filters: `keys` is `menuKeys("enter")` or several,
  `[menuKeys("arrowup"), menuKeys("arrowdown")]`, then a quiet `label`;
  they take only what the lead and the figures leave, the later ones give
  way whole, and a touch screen does not show them; name only keys the
  column really has),
  `selection: { count, actions, clear }` (while rows are selected the row
  becomes the bar of what can be done with them; the count stands in 14 px
  600 and is never cut, and actions without room go whole into a "…" menu
  from the end, right after the last one in sight; the way out stays at the
  end of the bar).
- `Path`: `label`, `items: { label, href? }[]`; where a page stands, in the
  head `Bar start` instead of `Tabs`. The last item is the page itself;
  without room the places before it shorten to their own width or 12
  characters first, and the page last. Places without room even then go
  into a "…" menu ("More places"): the middle ones first, then all. On
  the phone the path gives way and the shell's phone bar names the page; the
  head itself is hidden unless it holds a search, which stays as its symbol.
  In an `Inline` with a chip (a folder's sharing) the path behaves the same,
  and on the phone it gives way there too while the chip stays.
  A head whose start holds only a quiet `Text` beside its search gives way
  on the phone in the same way.
- `Steps`: `label`, `items: { label, meta?, href?, onNavigate?, state: "done" | "now" |
  "next" | "partial" | "late" | "ended" | "failed" | "skipped" }[]`,
  `vertical?`; a way of a few steps, such as a delivery's way inside its
  `Group`. It runs across where every step's words stand whole on one line
  in its column and down where they do not (a narrow column, the phone):
  each step's dot, words and `meta` on one row. It measures the words
  itself, before the first paint too; never fold it in app CSS or rotate
  its words. `vertical` makes it the steps of a run (a workflow): down at
  every width, each `meta` (its time, "2.3 s · Template") on a quiet line
  under its words; a `failed` step is red with a cross, the ones `skipped`
  after it a quiet dash.
  A `late` step requires `reason`: visible words such as “14 days overdue”,
  also read by assistive technology. Its mark is an amber warning, never a
  completion tick; only `now` has `aria-current="step"`. `partial` is done in
  part (a part payment; how much in `meta`), the done grey half filled.
  `ended` is where a way stopped (cancelled, refused): a dark ring with a
  square and a required `reason` that says how and by whom ("Cancelled by
  the customer on 2 Sept"); leave out the steps it never reaches. `href`
  makes `meta` a link, such as a settlement's number. A way that continues
  in another document is its own `Steps` with its own `label` below. Each
  mark says its state in words (`steps-messages.ts`); forced colours keep
  the half fill, the square and the dot in system colours.
  Recipe `record-groups`, state `ways`.
  Measures and picture: [Steps in the look](look.md#steps-a-things-way).
- `RowBox`: `label`, `columns: { label, cell: (row, index) => JSX, width?,
  align?: "end", text?, required?, derived?, state?: (row) => "ai" | "missing" |
  "error" | "locked", problem?: (row) => string }[]`, `rows`, `rowName?`
  ("Row"), `empty?`, `onAdd?`, `onRemove?`, `onRestore?`, `onMove?`. An
  editor for rows of several fields that people add, move and remove: the
  positions of an offer, bank accounts, identifiers. Each row is one box in
  field height; quiet lines part its cells, space parts the rows. A cell
  holds a v2 `Input` or `Select`, which takes the cell as its field (its
  name, such as "Qty, Line item 2", `required`, `aria-invalid` and its
  problem as description), so it needs no `Field`; `text` cells hold a
  computed or locked value. A `state` colours or outlines its cell, never
  the box; a cell at a corner carries the box's inner radius. `problem` is
  the cell's own sentence: under the box while it is an `error`, only heard
  while `missing`. `width` is the column's least width, the room its longest value
  needs (140 for the first column, which takes the rest, 80 for others; an
  amount of eight figures about 120); below their sum, with grip
  and menu (×16/14 below 1024 px), the rows stack in floors: the first field
  over the whole width, the others under it with their labels. Where that
  floor has no room for them all, the grip and the `derived` fields go
  (a net amount beside quantity and price), and narrower still the floor
  parts in two. The editor follows its own width, not the window's. `+`
  row name under the rows, or the empty state's action, calls `onAdd`, and
  so does Enter in the last control of the last row (never while an input
  method composes); the new row's first control takes the focus. Each row's
  menu moves it up or down and removes it; Alt+↑/↓ moves it from any cell,
  the grip by drag. With `onRestore` a removal shows a toast with Undo,
  which puts the row back before the row it stood before. Keep each row's
  object while it changes (a store), so its controls keep their focus. Not
  for one field per row (a `Field` each) or data to read (`Table`).
  Recipe `row-box`.

### Notice

- `Notice`: a band from line to line, also in a `Section` and a `Dialog`:
  its tint from edge to edge, its words on the text edge, no frame and no
  line of its own; notices one under the other touch. `tone` `note`,
  `neutral`, `ai`, `bad`, `warn` (`note`, a calm hint, and `neutral`, words
  that are no warning such as an internal note, both stand on the quiet
  grey ground with a sign in the ink of the words; `warn` is the one warm
  tone; the words are the row's type in every tone); `title`, `meta`, `icon`,
  `actions` (≤ 2 text buttons; `disabled` on one that cannot be taken
  now, and the sentence says why), `primary` (the one thing to do, such as
  "Reload": a framed button after one quiet text button at most; it is
  no primary of the page; an action whose icon is the notice's own sign
  shows no icon, so the sign stands once), or `deeds` (one to four, for a state with
  several ways out, such as a device copy that could not be saved: on a
  line of their own under the words, on their edge, all of one size, the
  first framed and the others quiet; two to a line on a phone; the band
  then has as much room above and below as at its side), children (the sentence and its
  consequence), `icon={false}` (drops the sign, its words then start at
  the inner edge, as an internal note whose title says what it is; `inset`
  is deprecated and changes nothing), `announce` (`false` for a `bad`
  problem already there on load: it reads as a note, not an alert; the
  default announces it). Use it for errors with a way out instead of
  "try again" buttons of your own. Without a title its sign and adjacent
  deeds centre on the first text line, even when the message wraps. A
  phone deed under the text leaves the sign at that first line; a short
  band stays vertically centred. With a title, adjacent deeds align with
  its first line; phone deeds below the text keep their place. On a touch
  screen its `actions`, `primary` and `deeds`, and a button that is the only
  element among its words, take taps in an area at least 44 px high around
  them, without growing. To make room, two lines of `deeds` stand 16 px
  apart, and a sentence that is a button stands further from what is under it.

### Digest

- `Digest`: the newest few without lines: `items: { icon, color?, date,
  title, state: { icon, label, tone? }, text, href? }[]`, or `activity`:
  `{ id, person?, actor?, text, time, at?, place?, href?, onNavigate? }[]`.
  Use `<Digest timeline activity={events} />` for a history. A 1 px line
  joins the 17 px markers. The markers start on the text edge of their place,
  under the words of the head over them; add no padding of your own.
  A history by days is one Digest per day with `day="Today"`: a quiet head
  without a line, not a `Section` per day.
  Put the action in `text`, emphasizing the object with
  `<Text weight="strong">`. The line below shows `actor`, localized
  `time` and `place` ("Kim · 8 min ago · Planning"). An entry that is 700 px
  wide or more is one line of 42 px (44 px on a touch screen): at its end stand
  `count` with the arrow, `tag`, this text and `end`. Where the times should
  stand under each other, say the origin with `tag: <Chip yours>Web</Chip>`
  instead of `place`. Every entry with `detail` shows the arrow. Give `at` the ISO
  timestamp. Omit the place if the heading names it. Use `person` with
  the actor's name for a face or `icon: "code", actor: null` for a
  localized automatic event. A plain activity puts the actor first.
  Keep the same `id` across refreshes. Use `href` to open the object
  and `onNavigate` for in-place navigation.
  Put extra content in `detail: () => …` and an independent action in
  `end`. Give each action a distinct accessible name so focus can follow
  it when the event updates. If the action disappears or its link changes,
  focus returns to the disclosure button or the row. For a window of
  events use `<Digest.Event timeline entry={event} virtual
  connected={hasNextInGroup} />` in `VirtualList` with `lines={2}`.
  Use `<Loading lines={2} lead="timeline" />` for the first page and always set
  `loadingShape={{ lead: "timeline" }}` on the list: it draws later pages and lets
  the list take the height of its events, one line or two.
  For expandable events set `rowHeight="auto"` on the list. It measures each row by key. Escape returns focus to
  the disclosure button in a timeline. Store `open`
  by event ID and update it in `onOpenChange` when rows can unmount.

### FilterBar

Use `query` from `defineListQuery` in `@k2b/ui/v2/list-query`, `state` and
`onChange`. See [list queries](list-queries.md) for the order above a table,
search, counts, statement placement, ordering, history and view choices. `fields` and
`statements="below"` are mutually exclusive. `statements="only"` shows what
is set, Reset and `results` for a page that offers its filters elsewhere:
its parts stand in the page's own wrapping flex row. Keep that row while
`onOpenChange` reports an open editor, tell the count with `announce`, and
pass `results=""` while it is unknown. `variant="toolbar"` takes
external search. `base` supplies the filters for Reset. `names` holds
resolved labels per field. `note` holds quiet supporting text. A field with
  `required` and `quiet: true` is the list's scope at
  that value (a space's active cards): no statement, and `results` names
  it ("41 open"); another value is a filter with ×, which returns to it.
  A state the app takes in late (after it has loaded) is fine: a new
  statement and its open editor stay until `state` holds the value. Tests
  find the statements at `[data-slot="statements"]` and the end at
  `[data-slot="end"]` inside `[data-k2-part="FilterBar"]`.
- `ListOrder` shares the query and state. See [list queries](list-queries.md).
  Its two buttons are as wide as the value they show; other menus named by a
  value keep room for the longest one.

### Lookup

`value` and `onChange` use arrays of codes even with `single`.
`limit` defaults to 8 and cannot exceed 50. `minChars` defaults to 0.
Give the visible search field a useful placeholder.

- `Lookup` takes `label`, `value`, `onChange`, `load`, `resolve?`, `known?`,
  `limit?`, `minChars?`, `placeholder?` (words in the empty search field;
  its name stays `label`); values that load while the person types, with
  the list open all the time: in a filter (the bar opens it), in a
  `Popover`, or in a `Dialog` that asks for this choice alone. In a form
  use `Select load={loadPeople}`. Directly in a `Dialog` it stands
  on the dialog's text edge, as the title and the buttons do. An item may carry its `face`
  (`{ avatar }` or `{ mark }`), then it is a row of two lines; with
  `unavailable` it stays in the list, dimmed, with the reason as its line.
  `single` makes it one choice (the Space a task goes to): no box
  before a value, a tick at its end, and only Enter, Space or a press
  choose; moving or extending the highlight never does. `disabled` locks the
  search field and every entry, such as while its form sends. While it is
  open its height never shrinks, so a narrower search moves nothing around
  it; the line about `limit` shows only when a search filled the limit.
  A choice moves no row: it gets its tick where it stands, and the chosen
  ones stand first after the next search. Only with several values in a touch
  workspace the list holds nothing but the matches: use “Selected” to review or
  remove the chosen values, even during a search.
  For one new destination use `single` with a draft in a `Dialog`.
  Show confirmation in its foot only after the destination changes.
- The keys of a `Lookup` move the focus itself, and the row with the focus
  has the ring. Typing in the search field marks no row, and Enter there
  chooses nothing. While the list still shows the matches of an earlier text,
  no key chooses from it: Enter and the arrow down ask for the typed text at
  once, and after the arrow down the focus goes into the list as soon as the
  matches are there. After a press the pressed row has the focus: Enter takes it
  out again (with `single` it stays chosen), and the arrow keys go on from
  it. They pass over a row that is `unavailable`, but not over a chosen one.
  From a chosen last row the arrow down goes to the first free row, or back to
  the search field when no row is free. The arrow down in the search field goes
  to the row that had the focus last, also after a new search. If that row is
  gone, it goes to the first chosen row, or to the first row when none is
  chosen. So after a choice and a new search it goes to the row just chosen, if
  that is in the list, not to the new match, and Enter takes that row out again.

### RecordHead

Follow [record alignment](look.md#5-the-open-object-has-a-tinted-head).

Its name takes focus from a script, never from the Tab key, and draws no
ring. Once the keyboard opens a detail (J/K in the list, Back on the phone),
move focus to `h1[data-k2-name]`, so a screen reader says what opened.

- `RecordHead` as a pane's `head` is the record's own head (the default for a
  record's page): on the app's tint, the sign of 40 px, `name` in 18/600 and
  `meta` (wraps in the expanded head), `actions` at the end, `facts: { label, value,
  hint?, status?, wideOnly?, lead? }[]` (usually up to four; every fact given shows, folding to a second line where the room ends;
  label over value, 36 px apart, no box; each value on the face line of 24 px, a word, a face and a control centred
  on it. Give one short text or numeric fact `lead: true` for the large app-colored value. It stays beside the name when the head scrolls away on desktop. Its `hint` stays small on the same baseline and moves below where both do not fit side by side; the lead value breaks only where it is longer than the whole row. Text wraps. Phones fit two facts per row when possible and keep the arrow, number and currency of
  an amount together on one line. `wideOnly` leaves a fact out on the phone, where the app keeps it elsewhere), `problem` (one line in the waiting tone), `note: { tone, icon, title, text?, action? }`
  (a problem or a fact to know first: what it is over what follows from it, its one deed at the end, under the words on
  the phone; `RecordNote`) and
  `tabs` (a `Tabs`, or a `Bar` of tabs and an end) as the head's last line
  on its bottom edge. Put no strip of figures under it.
  `steps` (a `StepsProps`: `items` and `label`) is the record's way as
  data, such as an invoice from draft to paid: the head draws it under the
  facts at the name's edge, in the facts' rhythm (16 px, 14 on the phone),
  across where its words fit and down where they do not; a head in its one
  line (`condense`) leaves it out (recipe `record-scroll`, state `way`).
  Only the record's own way belongs there, never a way among its content.
  `deeds` are the record's deeds that stand with their words under the
  facts, after its way, at the name's edge, such as "Revoke" of a
  shared link (`Button danger`): a row that wraps and never folds, on every
  width and on the phone; a head in its one line (`condense`) leaves the
  row out and lists them in its "…" after the folded `actions`. Use it for a
  deed that must stay in sight with its words; the head's usual deeds stay
  `actions`.
  `pager: { index, total, list, prev?, next? }` (`RecordPager`; each target
  `{ href, onNavigate? }`) pages through the list the record was opened
  from: "‹ 3 of 17 ›" before the deeds, "3 of 17" a link to the list, a
  missing `prev` or `next` a disabled step; ← and → page too, never in a
  field, dialog, menu, listbox, tab, `SegmentedControl` or arrow-key part,
  never with a modifier, on a held key or while an input method composes,
  and only for the nearest paged record around the focus. The line of a head that scrolled away carries a copy; on the phone
  only the two symbols stand, in the head or at the way back's end before
  the deeds (recipe `record-scroll`, state `paged`).
  In a list with its detail, tabs that switch only the detail's views
  belong here, as `RecordHead tabs`, never in the head above the list:
  the list keeps its own head and does not change when the detail's view
  does.
  For a customer link, pass `meta={<Text href={url}>{customer}</Text>}`.
  Only plain text repeats in a scrolling head's summary.
  By default the name wraps between words (look rule 5). Actions fold into "…"
  first when it needs more than two lines. For a generated title in a pane
  head or head bar, `clampName` limits it to two lines and keeps the full
  text in the heading and its tooltip.
- `RecordHead` in a head `Bar start` (a record in a list's detail, a run):
  `name`, `avatar` or `mark`, `kinds`, `ids: { label?, value,
  icon?, href?, copy? }[]`, `wrap`, `meta`, `brief` (with `condense`: what stands
  beside the name only in the one line, such as the open amount), the identity in the bar's line. A person leads
  with `avatar` (round); a place or thing with `mark` (a `Mark` without
  `label`: its symbol on its colour, or its picture such as a logo, square
  with rounded corners), never both. When the head has no room, the ids give
  way first (always on the phone), then the name is cut with "…"; the
  head's actions keep their place. On the phone the head is one row of
  57 px, and kinds without room beside the name leave it. With `wrap`, the name wraps between words. An overlong word ends in
  an ellipsis. The heading and tooltip keep the complete text. The
  head grows with the name before hydration; mounting keeps the same
  height. Renaming to a longer name can move the content below.
  In a narrow place such as a side panel, `compact` sets the name in a
  row's strong words (14/600) instead of 18/600. `switcher` chooses what
  the record shows right beside the name, such as a chat's thread: a
  `Menu variant="text"` whose words may end with a `Dot` for news in
  another choice. Where the row is short the name is cut first, down to
  6ch, then the switcher's words with "…"; its dot and chevron stay whole,
  and its whole words stay its name and its hint on hover.

### SplitButton

`SplitButton action={{ label, icon, onClick | href }} items={[…]} label="Create other types"`:
a main way with a menu of the other ways beside it ("New task ▾" with
"New appointment" and templates). Two buttons joined into one shape, each a
Tab stop; the chevron opens the menu (Enter, Space, arrow down). `label`
names the chevron. `variant="primary"` for the page's main action; with
`floats` (and the same action as `Workspace primary`) the phone shows the
main way as the floating button and the other ways behind a "…" in the head.
For a button whose only deed is its menu, use `Menu` with words or an
`Action` with `items`.

## Overlays: Dialog, Menu, Popover, Toast

- `Dialog`: `title`, `open` and `onOpenChange` (the screen keeps the open
  state), `foot` (the buttons, the main one last: the dialog's own one
  primary), children (fields, a notice, text that scrolls). The regular
  width is 480 px or 560 px with `Field.Beside`. Use `wide` (720 px) for
  dense editors with assignments, dates or related fields. Verify long
  labels, full selections and the phone sheet. A stage has its own layout.
  Below 1024 px a regular dialog becomes a sheet from the bottom
  that a swipe down closes, `wide` or not; its foot is the phone's foot, as a
  `Pane` foot's: the buttons 48 px high, the main one taking the room the
  others leave; a `status` stands above them. A dialog that has one keeps
  the place of two lines there from the start, also while it is `undefined`.
  Buttons that do not fit side by side stand below each other in their
  order, the main one last, and a label longer than a line wraps in its
  button, so write each label in full. In a sheet too low for them the foot
  scrolls, so the field in use keeps its room.
  The buttons stand as far from the right and the bottom as the title from
  the left (20 px, 16 px on the phone); `foot={null}` leaves no empty bar.
  Fields that Enter should send may stand in one `<form>` directly in the
  dialog: it lays them out as the dialog does, with the same gap and edge.
  `stage` is a whole task in columns, such as choosing files (places, a
  folder, the file in focus): 1120 × 720 px within the window, one fixed
  size so nothing moves while a folder opens or a preview loads. A column
  the person widens (a preview at the end) gets a `Seam` with `after`. Its children lay out their columns themselves in one
  element that fills the body; each column scrolls on its own, and head and
  foot carry their clear line. On the phone the sheet takes the window's
  height. `status` is one quiet line at the start of the foot, beside the
  buttons, announced when it changes: what the choice holds or why the
  main action waits ("3 files · 1.5 of 25 MB"). In a `wide` dialog it
  wraps beside the buttons: two lines are as high as a button, so words
  that come, grow to two lines or go move nothing. In a regular dialog a
  status that does not fit beside the buttons takes a line of its own above
  them and wraps there; the buttons stay at the end under it. A longer one
  that changes while
  the dialog is open keeps the dialog's top, its content and its fields in
  place: the dialog grows down while it has air, then the content gives
  room and scrolls, never past the end of the focused field; past that the
  dialog moves up, then the content scrolls as little as shows the field.
  A sheet keeps its box (growing would move the field under the finger):
  two lines have their place, and only for a third the content gives the
  room and scrolls. Content that loads gives the dialog the height of that
  content once, as far as the window allows, whether the status changed before
  it or with it; the next status holds the field again. What the person
  changes themselves (typing, a paste, a part that a press opens), a hint or
  an error under a field, and a height that changes where nothing came (a
  turned phone, a late font) do not count as loaded. There is no other
  place for it: never a second status above the foot.
  The first field takes the focus (on the sheet the first control that is
  no text field), else the first action of the foot; focus stays inside,
  Escape and the close button close it, focus returns to what opened it.
  `dismissible={false}`: a press outside, a swipe and the back gesture do
  not close it; Escape, the close button and the foot still do. With
  `dismissible="buttons"` Escape does not either: work is under way in it,
  such as an event made for a mail.
  `busy` while the main action runs (a base being made): nothing closes the
  dialog, the close button included, so the result (a new page or an error)
  has a place; keep the screen's Cancel disabled as long. Say a failed
  action in `status` (`Text tone="bad"`), at most two lines, and pass
  `undefined` before.
  `footStart` is a quiet way to another task at the start of the foot, such
  as a text button "From a file" beside the buttons of "New base";
  while the status has words they take its place. The phone's sheet leaves
  it out, so offer that task another way there.
  `firstFocus` names the field that takes the focus where that is not the first
  one, such as the name below a question that is answered already; the phone
  still skips text fields.
  From the first press or key in it, a dialog keeps its top: content that
  grows (the part a choice shows) does not centre it again, it grows down.
  A dialog about one thing (a base to export, a field to change) carries
  its sign with `mark` (`icon`, `color`: a 32 px `Mark` before the title)
  and one quiet line of facts under the title with `meta`
  ("workshop.sqlite · 24 MB"); the head grows with them.
  The part draws the room at the head, the sides and the foot. Add none.
  Omit repeated headings and descriptions of visible controls.
  **Alternatives:** one primary path, chosen by default. When an alternative
  changes which fields are needed (assign, rebook, close with a reason), put
  a `Choice` at the top of the children, before those fields: `name`,
  `label`, `options={["Assign", "Rebook"]}`,
  `value` and `onChange`. Render the fields for that value and name the
  footer's one primary after the chosen action; preserve entered values
  when switching back. A role or another value within the same form is
  still an ordinary field, as in `dialogs.tsx`.
  When an alternative uses the same fields (save, save and close), keep
  the primary visible and put the alternatives in a quiet `Menu` in
  `foot`, before the primary: `label="More actions"`, `variant="ghost"`,
  `items={[{ label: "Save and close", onClick: … }]}`.
  Keep the alternatives for one task in the same `Dialog` without tabs.
- `SettingsDialog` gives one resource a window with several categories.
  Create one `const settings = createSettings()` per opening. Mount the
  window directly with `title`, optional `meta`, `settings`, `tabs` and
  `onClose` that unmounts it. It already supplies the dialog and save controls.
  - Each tab has `id`, `label`, `icon`, optional `group` and
    `content: () => JSX.Element`. Use unique, stable IDs of up to 64 characters.
    Start with an ASCII letter and continue with ASCII letters, digits,
    hyphens or underscores. `initialTab` names the first category to show.
    Choose labels that work on their own in the phone's category picker.
    Use `heading` for a longer desktop title. For a shortcut inside a panel,
    read `const dialog = useSettingsDialog()` in the component and call
    `dialog?.openTab(id)` on click. It focuses the target tab or phone picker
    and ignores unavailable categories.
  - Visited categories keep their inputs and scroll positions. Call
    `settings.add({ changes, discard, save })` inside each independently saved
    form. Removing the category also unregisters its form. Use `invalid`
    for local errors and `verify` to check revisions before the first write.
    `changes()` returns a list of safe descriptions. For secrets, name the
    field only. `describeChanges(draft, labels)` shows old and new values.
  - Save and Discard appear when a form changes. After the server confirms
    a save, call `draft.saved(stored, sent)` before returning. If a later
    save throws, the error and remaining edits stay visible. A retry skips
    saved forms. Use `settings.ask` for a question and `settings.openDetail`
    for a separate item editor.

### SettingsBar

On a page with several related forms put `<SettingsBar settings={settings} />`
last in the pane. It includes `UnsavedBar` and coordinates the forms.

### SettingsContent

Wrap fields and sections below an `h2` in `SettingsContent` for compact
spacing and level-three section headings.

### Search and confirmations

- `SearchDialog`: the frame of a search over everything, such as an
  application's global search: `label` (its name; it has no head),
  `open`, `onOpenChange`, children (the search lays itself out and fills
  the frame). 1160 × 740 px at most, 40 px below the top of the window;
  below 1024 px the whole screen. The first text field takes the focus;
  Escape and a press outside close it. Content that takes Escape for a
  step back (`event.preventDefault()` on its own element) keeps it open.
  Give it a `Pane` with a `SearchHead` as `head` and a `List results`.
- `SearchHead`: the head of a `SearchDialog`, never an `Input` in a `Bar`
  there. The whole 56 px line is one text field with the search symbol
  before it and "Esc" at its end; below 1024 px "Cancel" stands there and
  calls `onCancel`. `label`, `placeholder`, `value`, `onInput(value, event)`,
  `onKeyDown`, `onCaret` (the caret may have moved), `maxLength`, `ref`,
  `start` (what narrows the search, such as a scope), `end` (a sign that it
  runs, which keeps its room) and `results: { controls, expanded, active }`:
  the id of the list, whether it shows results, and the id of the marked one.
- `List results={{ id, marked }}`: what such a field found. The focus stays in
  the field, the row whose `value` is `marked` takes the blue tint, comes into
  view and has the id `<id>-<value>` for `results.active`. The rows stay links
  without an underline and hold no controls. In `onKeyDown`, ↑ and ↓ move the
  mark and Enter opens the marked row, unless `isComposingKey(event)`; typing
  marks the first row again. Wrap the found words in `Hit`: in a search window
  they stand on yellow, as in the global search of Cloud.
- `Dialog.confirm({ title, confirm, description?, cancel?, danger? })`:
  resolves `true` when the person agrees. `danger` makes the agreeing
  button red, for every deed that takes something away: it deletes, removes,
  revokes or disconnects, also when a trash can bring it back, or discards what
  the person entered. A question that only leaves, pauses, resets a view or
  publishes stays blue. The `confirm-danger` check finds a question without it,
  and a menu entry or an `Action` that leads there.
  An alert dialog without a close button,
  never a sheet; focus starts on the other button, Escape answers no, a
  press outside does nothing. Call it from a menu entry with `void`, so the
  menu closes while it asks. Opened while a modal `<dialog>` is open (a v1
  settings dialog), it stands inside that dialog, where it takes input.
  From a native popover, it preserves the draft and returns focus there; Escape closes only the question.
- `overlayParent()`: where an overlay that brings its own host mounts, such as
  a dialog opened from code: the focused control's nearest open auto or hint popover within the current native modal, otherwise that modal, else `<body>`; temporary manual popovers such as menus are skipped.
  Nesting keeps a native auto popover's draft open; staying inside the native modal keeps the overlay interactive.
- `tipText(words?)`: the shared tip for a symbol a screen draws itself, where no
  `Button` fits (a drag grip, a colour in a grid of colours, a mark in a row):
  `<button type="button" aria-label="Copy address" data-k2-tip={tipText()} onClick={copy}><Icon name="copy" /></button>`.
  Without words the tip says the `aria-label`; with words, those. It costs one
  attribute, loads with the first hover and works in the server's markup. The
  `icon-controls` check reports a `title` on such a symbol. In older code the page
  turns the `title` of a button or link without visible words into this tip. A `title`
  stays right only for the whole of words that a narrow place cuts.

- Keep up to seven actions flat, group longer menus by task in sets of two to five with short localized titles after the untitled frequent actions, and put destructive actions last, in red and set apart by space. Draw no lines between groups.
- `Menu`: `items`, the button's look like `Button` (`label`, `icon`,
  `variant`, `disabled`; children are the words). `hosted` marks the page's own "…" in its head:
  a host that repeats it in a bar of its own on the phone
  (`data-k2-host-menu` on the v2 scope) opens this menu from there.
  `switches` marks a menu
  that switches between peers, such as the base in a sidebar: it ends in ⇕
  instead of the chevron. Without words it is the
  quiet "…" (`dots`) named by `label` ("More actions" by default); in a
  head it stays on the phone. With words, the words are its name and
  `label` is not used; `name` says what they name before them ("Text style"
  with the words "Normal" gives "Text style: Normal", the words stay in the
  name). `tip` is the words of its tip where the "…" stands without words and
  its name says more than the eye needs, as on `Button`. `marked` draws the small
  mark of a filter on a button without words while the choice differs from the usual
  one. `onOpenChange` says when it opens and closes: hold back what would push its
  button away, such as a warning above it, until it closes. A menu named by a value keeps the width of the longest value it can
  show, so a new value moves nothing beside it: by itself when its words are
  the chosen option of one of its `choice` sections ("Month ▾"), or with
  `values` (every value it can show, such as "Normal", "H1" … "H6" while it
  offers only H1 to H3). `keepFocus`: the menu leaves the focus where
  it is, such as a text style in an editor's toolbar: a press on its button
  or an entry takes no focus, so the caret stays in the text and a phone's
  keyboard stays open; it opens beside its button also on the phone (no
  sheet). Only the pointer's way holds the focus: keys open and walk it as
  any menu's, also keys used after the pointer opened it. It holds flat
  menus and choices; a submenu or a panel takes the focus (a warning while
  building). An entry: `label`, `icon` or `color` (a data
  colour as a dot before the words, such as an area; it goes through the
  colour guard and adds nothing to the name), `onClick` (a
  Promise keeps the menu open and the entry busy), `href`, `danger`,
  `disabled`, `color` (the data colour of what it stands for, such as an
  area of a notebook: a dot in the symbol's place, or the symbol in that
  colour; a hex colour is kept at 3:1, `oklch()` and `var()` stand as
  given, anything else leaves the entry neutral), `accent` (a palette
  name such as `"violet"`: the words and the symbol of the one entry that
  stands apart, such as making something with the assistant, at 4.5:1 on
  the menu and on a marked entry, light and dark; `danger` and `disabled`
  take its place), `meta` (a quiet note at the end, such as a count),
  `keys` (the keys that do the same, at the end: `menuKeys("mod+d")` draws
  keycaps, ⌘ D on a Mac and Ctrl + D elsewhere, and brings the keycaps' code
  along. Import `keyboardPlatformScript` from `@k2b/ui`. Running it in
  the page's head shows the Apple ones on an Apple device before the first
  paint, else Ctrl; words such as "F2" or "Del" stand as a quiet hint; a
  touch screen draws neither), `key`
  (in a `Table menu`: the named key that runs it on the row's focus, such as "F2" or "Delete"; no letter, arrow,
  Enter, Tab or Escape, never with a modifier), `description`
  (one quiet sentence under the words, such as what a level of access allows or
  why a disabled entry cannot be chosen; the entry grows to two lines), `checked`
  (an entry that toggles; `onClick` flips it, the tick stands at the end),
  `page` (the entry leads to the page that is open: a link with
  `aria-current`, in the app's tint),
  `items` (a submenu to the side), or `panel` (`menuPanel((close) => …)`,
  which brings the panel's code along, so a menu without a panel loads none
  of it; a panel such as a `DatePicker` as the next step: a dialog of its own that takes
  the place of the menu the entry stands in, under a head that leads
  back; its own keys and focus, so the arrows stay with the calendar;
  Escape and the back button lead back; it calls `close` once it
  picked), and `current` (the value set through that
  submenu or panel, such as a reminder's time: at the end in the app's
  colour and part of the entry's name; it takes the place of `meta`); or
  `"separator"` between groups; or a section `{ title, items }` under a
  quiet heading, with an optional `icon` (a small tile in the app's colour
  before the heading). A section with `choice` and `onChoose` is one choice
  (reply kind, sender, order): its entries are options (`value`, else
  `label`), the chosen one carries the tick, choosing another closes the
  menu and calls `onChoose`, choosing the ticked one only closes it. A
  choice whose options say enough by themselves may have the `title` ""
  (no heading); `choice: ""` when none is chosen yet. Options carry no
  `href`, `onNavigate`, `onClick`, `checked`, submenu or panel (the types
  refuse them): views that are pages are links in a plain section, the
  open one with `page`. Air around sections and before the
  first `danger` entry comes by itself; a menu draws no line, and a
  heading stands on the edge of the entries' signs. `columns` (2 to 4) lays the sections side by
  side, for a menu of three or more sections of a few entries each, such as
  an order's or an article's "…": give
  each section an `icon`, put a key in `meta`; a line runs over the whole
  menu between rows of sections, Left and Right move to the entry at the
  same place in the section beside, and the phone's sheet stands the
  sections under each other. Columns are for the frequent sections; the
  rare ones become one entry each with a submenu (`items`) at the menu's
  foot, so the menu stays at most about half the window high. The menu lines up with
  its button; there is no `align`. On the phone it is a sheet from the
  bottom with entries of 44 px; a submenu is the sheet's next step under
  its entry, which leads back, and a panel is a sheet of its own.
- `Menu.Context`: `items`, and one element as child, such as a `Row`. A
  right-click or a long press opens the menu at the pointer, Shift+F10 at
  the element. It adds no wrapper, so a `Row` stays a child of its `List`.
  Give the same entries to a "…" in the row's `end` for those who do not
  right-click.
- `Popover`: a panel behind a button: the button's look like `Menu`,
  `title`, `content` (primitives such as `Check`, `Facts`, `Text`), `foot`
  (the buttons of one or two fields, the main one last and `primary`: no
  line, one edge from the right and the bottom, in view while the content
  scrolls; never a `Bar` in `content`). Escape
  and a press outside close it. Like the menu's "…", a button without words
  stays in a head on the phone; there the panel is a sheet from the bottom,
  which a swipe down also closes. `open` and `onOpenChange` let the caller
  close it after a pick. `trigger` gives the panel a button the page drew
  itself, such as one in the server's HTML of a text: the panel then draws none, `label` names it, and it stays open
  when another element takes the button's place. `width` sets the panel's width in px. A question, the file chooser or a `Dialog` that opens
  from it leaves it open with what was typed, and the focus returns to it. For a hint on one child, pass text or a short,
  non-interactive JSX preview to `tip`. It follows the child's theme and
  stays open as the pointer moves onto it. Keep the control accessible
  without the hint. An icon button needs none: its `label` is its tip.
- `ActionBar`: `label` (for assistive technology, "Actions for …") and
  `actions`: `{ label, icon?, primary?, keys?, short?, folds?, href? |
  onClick?, disabled?, busy? }`. The actions on one thing as a floating
  pill at the bottom of a scrolling column, in the middle, on the surface
  of `UnsavedBar`, with the words of one `primary` in blue and no filled
  button, `keys` ("⌘↵") beside the words. Put it last in a column that scrolls in
  its own flex column (a preview): it sticks 16 px above the bottom and
  keeps the room of its own height at the end, so it never covers the last
  line. On the phone it spans the column above the safe area without keys;
  `short` words replace the label there, and actions with `folds` move into
  its "…". Not for a page's own actions (head) or a form's save
  (`UnsavedBar`).
- `SelectionBar`: `count`, `actions: { label, icon, primary?, onClick,
  disabled?, reason?, busy? }[]`, `more?` (menu entries), `onClear`, `all?: {
  total, selected, onSelect }`, `failure?: { title, reason, onRetry }`.
  A `disabled` action says why in `reason` ("One entry is locked"), as a
  `Button` does; in "…" the reason stands under its words.
  Never put a `SelectionBar` inside a `Dialog`. Put the count in `status` and the actions in `foot`.
  What is chosen in a list or table: the count, its deeds, "…" and
  "Clear selection" (Escape) on a floating pill at the bottom of the pane, in the
  middle, in the shape of `UnsavedBar` (on the phone the floating main action
  gives way). The count stands in a blue circle and is read as "5 selected";
  the `primary` action has blue words, every other one is its symbol with a
  tooltip. Put it last in the `Pane` of the list, also while
  nothing is chosen: its room stays at the end of the list, so nothing
  moves when it comes. A column of a split fades its end while more lies
  below. While entries are chosen, the column at whose bottom the bar stands
  does not fade, so the bar keeps its colour: the list's own column, or the
  column around the pane or split that holds the list. Deeper nesting, such
  as a split in a split inside a column, still fades the bar.
  The `primary`
  action keeps its words at every width, also on the phone. What has no room
  gives way in this order: the other actions go into "…" from the end, before
  `more`, then "Select all", then the words of the `primary` action are cut
  with an ellipsis; they stay its name and its tip. The count stays also
  where the words hold the number. Where the list's column does not scroll by
  itself (on the phone, a `Pane side` column that wraps under the list, a list
  in a scrolling column), the bar stays at the bottom of what is visible while
  entries are chosen, also with the list scrolled out of view, above other
  floating bars there. The app needs no CSS for it. A deed that destroys stands best in `more`, `danger`, and
  asks first; on the bar its symbol is red. While
  an action is busy the views and filters rest in place. Keep the same
  `createCollectionSelection` across views. Its optional `scope` returns the
  confirmed result key and eligible total. Change the key on a filter or
  permission change. Use `all()` for loaded rows, `selectAllResults()` for
  the server result and `clear()` to drop all IDs and exceptions. While
  the pane's `UnsavedBar` shows, what is chosen stands in its `StatusRow`:
  one floating bar at a time. Offer `all` only where the server knows the
  number and runs the deed on the whole list. Use it in place of
  `StatusRow selection` in a list.
- The floating bars (`SelectionBar`, `UnsavedBar`, `ActionBar`) share one
  look in every app: a white pill (in dark mode the surface's colour) with a
  fine edge, a soft shadow and fully round ends, 48 px high (52 on the phone)
  with controls of 36 px (44 on a touch screen). The number stands on the left
  in a blue circle, a pill from three digits; it is the only blue area. The
  main action has blue words and no filled button, hover and pressed are
  light tints, a failure puts a red sign in the number's place. The app's
  colour never reaches a bar. The controls are concentric with the bar's
  ends. `readFloatingBars` of `@k2b/ui/v2/testing` reads both for an app's own
  bar.
  The page goes on behind a floating bar to the bottom edge of its column,
  always: the column never ends above a bar, and no strip of bare ground
  stands behind one. The bar's room is at the end of the scrolled content, so
  the last row or field can stand above it. The library does both; an app adds
  no padding for a bar.
  An app's own floating toolbar (an editor's formatting pill) takes the
  same look with the class `k2-floatbar`; its controls use the page's own
  colours (`--k2-text`, `--k2-surface`, `--k2-bad`) and have round grounds.
  An app whose toolbar is always part of its page (an editor's formatting
  pill) may add `k2-floatbar-plain`: its v2 buttons stay 32 px. With
  `k2-floatbar-dock` the bar docks where the app area is narrower than
  75rem: a line above it and square corners. Put it last in a `Pane` (a child
  of its column, no position of its own): it sticks 22 px above the column's
  bottom in the middle (16 px and the safe area on the phone), and scrolled
  to the end the last row stands whole above it, as with the other bars.
  The floating controls of the v1 PDF viewer carry the class too (zoom,
  pages and paging arrows), so on a v2 page they wear this look; on a v1 page
  they keep their glass. `Lightbox`
  has no floating controls.
- `ProgressTray`: `title`, `icon`, `summary`, `progress` (0 to 1), `rows:
  { key, label, mark?, state: "waiting" | "running" | "done" | "failed",
  detail?, error?, onRetry? }[]`, `foot?`, `action?`, `onClose?`, `open`,
  `onOpenChange`, `announce`. Work that runs on while the person goes on,
  such as an upload: a floating card at the end of its pane with the work,
  how far it is in words and as one line, the pieces worth a look (a failed
  one says why and offers "Retry", named after the piece), and a foot with
  what is left and the deed for all of it ("Cancel all"). Keep `rows`
  short: what runs at once, the failures and the next few waiting; `foot`
  counts the rest. It takes the surface with its edge and the float shadow,
  concentric at the radius of a card; at the bottom right on a wide screen,
  across the pane above the floating main action on the phone, and above the
  `SelectionBar` while entries are chosen, never on it. It moves nothing in
  the list. Escape in it folds the list; it takes no focus when it comes;
  `announce` is the one polite sentence assistive technology hears, never
  a row at a time. Put it in the `Pane` of the list, after the
  `SelectionBar`, while the work runs; `onClose` lets the person close it
  once the work is over.
  `readFloatingBars(page, parts)` from
  `@k2b/ui/v2/testing` checks one look, contrast and concentric corners in a
  browser test.
- `useToast()`: call it in the component, then
  `toast("Moved to Suppliers", { undo: moveBack, status: "ok" })`.
  The returned id goes to `toast.dismiss(id)` to close only that toast without running its action, even before the Workspace loads; gone or unknown ids do nothing.
  Up to three white toasts stack at the bottom right in either theme, newest at the bottom.
  Without a `Workspace`, islands share that stack. When a component
  leaves, only its own toasts disappear.
  `toast("Copied", { status: "ok" })` shows a compact confirmation for five seconds.
  Repeating it restarts the timer. A title, action or error adds a close button.
  `undo` adds "Undo", `retry` adds "Try again" after a failure, and
  `action` offers a custom action (`{ label, onClick }`) or a link (`{ label, href }`).
  Each action keeps its own toast. `title` puts a short heading above a detail,
  as in `toast("The remaining item is shown above.", { title: "2 pairs matched" })`.
  `status` sets the icon. Assistive technology announces `bad` at once.
  `keep` holds a toast with `retry` or `undo` until the person acts, dismisses it
  or leaves the page. Use this when input would otherwise be lost.
  A toast reports a deed; it never replaces `Failed` or a `Notice` at the
  place of a problem.
- `announce(text, { assertive? })`: news for assistive technology that no
  element shows as it happens, such as a run that changed its state or new
  mail. It goes to the live region that `Workspace` brings in its server
  markup (also from another island; with several, the first one shown);
  the same news twice is said twice, a burst within 250 ms as its last
  news and at least once a second, and said news leaves after five
  seconds; `assertive` only for news that cannot wait, such as a run that
  failed.
- `usePhone()` and `phoneQuery`: whether the window is the v2 phone (below
  1024 px, `not all and (min-width: 1024px)`, the one query v2.css lays out the
  phone with). `usePhone()` is an accessor that follows the window, false on
  the server; `phoneQuery` is for `matchMedia` in a handler. Use them for the
  few deeds that differ on the phone (a dialog's focus, a deed that moves into
  "…"), never for layout, which is v2.css's, and never copy the query. Where
  the server's markup depends on it, read it only in what the server does not
  draw (a dialog, a menu, a handler).

## States

Follow [screen states](rules.md#before-building-a-screen) and
[failed loads](data.md#failed-loads). Use `Empty` for a successful read with
nothing to show. Use `fill` when the state occupies the whole area.
Pass one sentence as `text` and leave `title` out. The sentence says alone
what is the matter or what a person can do there. `title` (level 2, or
`titleLevel`) is for a state that is a whole page without a heading.

```tsx
<Empty
  fill
  illustration={<Illustration name="search" />}
  text={`No results for “${term}”. You can {action}.`}
  inlineAction={{ label: "clear the search", onClick: clearSearch }}
/>
```

When filters hide all rows, use `illustration={<Illustration name="filter" />}`
with `text="No items match these filters. You can {action}."`.
Label the action “clear the filters”. Clearing the search keeps active filters. Clearing
the filters keeps the order and grouping.

Translate the whole sentence. The last `{action}` marks the underlined
words. Without the marker the action follows the sentence.
Use `href` with optional `onNavigate` for a link. Use `onClick`
for a change here and `busy` while it runs. Prefer `inlineAction`.
Use `action` only for the first start, when it is the page's main deed.
Never use a button for no matches or beside an `inlineAction`.
With `action.floats` that button leaves the phone, where `Workspace primary`
repeats it. `secondary` is a quieter second way out after it. `quiet` is one
line without a motif, only where content stays in sight, such as a calendar
that keeps its empty days.
In the list of a `Nav` an `Empty` with an `illustration` stands in the middle
of the room down to the foot.

Use `illustration` to name the situation; without it the motif is `welcome`.
Never add a grey or coloured circle. `tone` on `Empty` is deprecated.
The workspace supplies its own detail motif. Leave quiet lines to the shared controls.

- `ErrorScreen`: `code`, `title`, `text`, `actions` (the primary `Button`, then
  one secondary), `foot` (a quiet invitation: `ErrorScreen.Invite` with `icon`,
  `label`, `keys` (the words with a pointer and keys), `touch` (the words on
  a touch device), `onClick`, and optionally `keyCap` for the key that
  `keys` names). A page
  that could not open: the code large as an outline, alone, centred, no head;
  stand it alone in a `Pane`. `compact` for a narrow column of words (a visitor page): at its start, smaller, the ways out at full width.
  An overlay that plays over the screen finds the parts at `[data-slot="screen-words"]`
  (with `screen-code`, `screen-title`, `screen-text` and `screen-actions`) and
  `[data-slot="screen-foot"]`.
- Use `Done` immediately after the last task. Only screen readers hear
  its `label`. For a visible completion sentence use
  `Empty` with `<Illustration name="done" />`.
- `Loading` takes `rows`. Follow [later loads](data.md#later-loads) for counts,
  `lines` (1, 2 or 3 text slots, as `Row.lines`), `lead` (`icon`, `mark`,
  `avatar`, or `timeline` for a virtual event, two lines in a narrow list and one from 700 px), `action` (`icon` for a button with a symbol), `time`, `marks` (reserve the result's corresponding
  slots, including the action's own line on the phone), `end` (`text` for
  words after the action, `button` for one icon button, such as "…"; words
  share the title's baseline, so leaving them out moves that line). Use
  `marks="chip"` for a status chip's baseline; boolean `marks` reserves text marks. For wrapping, give
  each text slot's visual line count: `lines={{ wide: [1, 1], narrow: [1, 2] }}`
  reserves a two-slot row whose second slot wraps to two lines below 1024 px.
  Both tuples have the same length. Measure representative result text at
  the same available width; unknown content cannot be predicted. Three-slot
  rows truncate, so normally use one visual line per slot. `groups={[2, 3]}`
  replaces `rows` with two `ListGroup` heads and five rows;
  `groups={[{ rows: 2, head: "section" }]}` reserves a `Section` head,
  its two rows and its bottom spacing and line. It stands where the
  result will stand; a `Table` takes `loading` itself and keeps the place
  of existing group heads and their row counts during later loads, each
  head a blank bar (its words, count and action unseen). Reserved controls
  take no focus, and loading is announced once.
- `Loading.Text` and `Loading.Lead`: the same placeholders for your own
  markup, such as a port's rows in a `Canvas` or a virtual list's
  placeholder row. Put one in each place that will hold something, in the
  row's own markup. `Loading.Text` is a bar as high as one line of the text
  where it stands (that place's font and line height); `lines` reserves
  wrapped lines, `width` takes pixels or a share (`"45%"`; 60 % when not
  set). `Loading.Lead` stands in the box that will hold the sign, picture or
  avatar and fills it, with that box's size and corners (`shape="round"`
  for a circle). Both are
  hidden from assistive technology; `said` on the first bar of one load says
  "loading" once. Rows of `Row` load with `Loading`, a `Table` with its own
  `loading`.
- `Failed` shows the motif `error` by default. Pass one sentence as `text`
  that names what failed, for example `text="The items could not be loaded."`.
  Bind `onRetry` to the read; “Retry” follows the sentence. Use
  `retryLabel` for the words at an `{action}`. Use `fill` where it is all that a page-high `Canvas` holds. Use
  `quiet` only for a failed action beside visible content or a failed next page:
  it hides the motif. Use `Failed` only for data that never loaded. Beside
  content that stays, use a `Notice` strip with a retry
  ([failed loads](data.md#failed-loads)). A connection that retries on its own
  says so in the `StatusRow`, without a button.
- `Illustration` takes `name`. The default for `Empty` is `welcome` for a
  first entry. Use `search` or `filter` for no matches. Choose `folder`, `calendar`,
  `preview` or `upload` for the space. Use `missing`, `lock`, `offline`
  or `error` for missing content, access, connectivity or a failed read.
  `done` is the general check. Reserve `inbox` for messages. The SVG around
  the drawing is 160 × 120 px and at most 96 × 72 px in a `Canvas` or
  a tile of a board. `Empty fill` and
  `Failed fill` in a page-high drawing keep the full size. See
  `illustrated-states.tsx`.

## Tools

- Inherit `useLocale` from `@k2b/ui/v2`. Host scripts include `foldScript`
  for bar layout before paint and `popupPropertiesScript` for CSS popup properties.
- `addressOf(display)` extracts an email address from its display form.
  `sameValue(a, b)` compares draft values. `isDataColor(value)` validates
  a palette colour. `useGrip(options)` handles resizing for custom drawing.
- `hostedMenus()` lists active hosted menus. `openDialog(content)` mounts
  an island dialog and resolves with the value passed to its close function.
  Obtain the toast function through `useToast()`. `Toast` is not a component export.
- Import `Chart` and `keyboardPlatformScript` from `@k2b/ui`, `MarkdownField`
  from `@k2b/editor/field` and `AdminWorkspace` from `@k2b/cloud/ssr/islands`.
- `describeV2(element, { layout? })`: the text outline of a screen; see
  `seeing.md`.
- `@k2b/ui/v2/testing`: `measureV2Layout(page)`, `describeV2Page(page)`,
  `settled(page)`, `visibleCount(locator)`, `visibleTexts(locator)` for
  Playwright tests; see `seeing.md`.
- Tokens for tests: `typeRoles`, `fontWeights`, `heights`, `textEdge`,
  `radii`, `hairline`, `gripTolerance`.

### Retain pane and table widths

Give `Pane.Split` a `persist={{ key, widths, max }}`. Read `widths` on the server with `readWidthCookie(requestCookie, key)` from `@k2b/ui/v2` and hand the same decoded array to the island. The server renders it already; never read the browser cookie during hydration. Server-only workspaces write it through `attachWorkspaces()`. In such a page a column may be an island of its own: its line moves the same, the width stays when the island draws it again, and a line with no column to move shows no grip. Prefer an island over a `.client.tsx` there; the server counts no room for a column it does not draw. Keys are stable, app-prefixed, 1–64 letters, digits, underscores or hyphens; use a fixed set. Every persisted pane needs a unique, stable `persistIndex` from 0 to 63, even when siblings open, close or remount; a pane without one stays transient. One `k2_widths_<key>` cookie keeps up to 64 widths as URI-encoded JSON, at most 2048 value bytes, for one year. Values clamp to the column minimum and required `max` in px; missing or malformed values use the defaults. Enter or a double click on a grip puts its width back to the default and forgets the kept one, so the next page starts from the default too. Fixed panes keep their own widths.
