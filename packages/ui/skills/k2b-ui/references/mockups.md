# From mockup to screen

Our mockup becomes the product. For a new or rebuilt screen the approved
mockup is the specification: it is ported 1:1, primitives carry the
behaviour, and what repeats across apps is lifted into the library later.
This page says how to build a mockup that ports, how to port it, when the
screen is done, and how a repeated part reaches `@k2b/ui/v2`.

## 1. Write the brief

One screen brief per screen, before the mockup: who uses it for what, the
three most important things ranked, the hero, the eye path, and what the
screen shows at 390, 1024, 1440 and 1920 px. The template is in
[the look](look.md#1-write-the-screen-brief).

## 2. Build a mockup that ports

A mockup ports mechanically when it already speaks the library's language.

- **Plain HTML and CSS.** One file per screen, or one page with numbered
  frames. No framework, no build step; a state that needs a click (an open
  menu, a dialog) is a frame of its own. A small inline script may set a
  state or repeat markup (many rows, ticks). A hash combines state words:
  `#worst-detail` sets `data-state="worst detail"` on the body. Select
  each token with `[data-state~="worst"]` or `[data-state~="detail"]`;
  the data fixture comes from `worst`, the phone's open pane from `detail`.
- **The real tokens.** Load the `@k2b/ui/v2.css` of the version the app
  uses and put `class="k2-ui"` on `<body>`; set `--k2-app` and
  `--k2-app-ink` on this mockup root as the starter does. The mockup's CSS reads the tokens,
  never copies their values: type `font: var(--k2-t-meta)` (also `-row`,
  `-body`, `-lead`), ink `--k2-text`, `--k2-text-2`, `--k2-subtle`, the
  line colour `--k2-line` (`--k2-hairline` is a whole border:
  `border-bottom: var(--k2-hairline)`), `--k2-surface`, `--k2-canvas`,
  the app `--k2-app-tint` and `--k2-app-text`, states `--k2-ok`,
  `--k2-warn`, `--k2-bad` with their `-dot` and `-tint` (and
  `--k2-warn-ink`), the edge `--k2-edge`, the heights `--k2-h-head` (56),
  `--k2-h-status` (52), `--k2-h-bar` (40), `--k2-h-row` (40), the widths
  `--k2-w-side` and `--k2-w-list`, the radii `--k2-r-control`,
  `--k2-r-round`, `--k2-t-figure`, `--k2-line-subtle`,
  `--k2-hairline-subtle`, `--k2-h-row-mark` and `--k2-font-mono`. Check a
  name in the package's `dist/v2.css` before you use it.
- **The system's numbers.** Five type steps (12/16, 13/20, 14/20, 18/24,
  30/34 once per screen), weights 400, 500 and 600, 1 px lines in two
  weights. A number without a token stays a number: list it with its reason
  in a comment at the top of the mockup's CSS.
- **One baseline, two styles per row.** At most two of font, size and
  weight; colour carries quiet and state inside them, and an accent is
  colour OR weight, never both. Codes use the row font with proportional
  figures; units stay the same size, only quiet. Reserve `--k2-font-mono`
  for sign-by-sign reading/copying in a `Facts` value. Centre icons on the
  text. Table names get free width first, then lose a secondary column,
  then wrap between words: two lines are the aim, a longer name wraps and
  is never cut (look rule 4). Mark rows `data-v2="Row"`; `shoot.mjs` warns on baseline drift
  over 0.5 px per physical line or more than two type styles (family, size, weight)
  across the row.
- **Row and head marks.** These dotted roles are mockup marks, not component
  exports. Titles (`data-v2="Row.Title"`) wrap between words and are never
  cut; two lines are the aim. Mark a multi-line row's amount
  `"Row.Amount"` and its action `"Row.Action"`: they keep separate columns,
  beside each other on desktop and phone. Mark the complete record name
  `"RecordHead.Name"`; it wraps without clipping at every width.
  `shoot.mjs` warns on a title's locale-segmented word split across lines
  although it fits on one, a clipped record name, or stacked/overlapping amount and
  action boxes. Text split across nested inline elements and language-specific
  sensible breaks need visual review; these marks cannot prove those.
  Cross-row column alignment stays a visual check: rows can belong to
  unrelated grids, so comparing every marked amount's x-coordinate is unsafe.
  Mark drawer/collapsed navigation `"Nav drawer"` and its head-row create
  action `"Nav.Primary"` inside `"Bar head"`: at 1024–1279 px the check
  requires that action visibly inside the head. Mark a standalone frame
  `"Workspace standalone"`, its head menu `"Nav.Toggle"`, and its sheet
  `"Sheet navigation"` (closed is fine); below 1024 px it warns when either
  is missing. In a detail keep the menu beside the back control. The sheet's
  actual opening, focus and return need an interaction check, not a presence
  warning. All are non-fatal `console.warn` checks; missing marks hide gaps.
  Look rules 4, 5 and 11 say how the primitives draw these.
- **Rows of several fields.** The port is `RowBox`. Draw it with the part's
  own markup and classes from `v2.css` (`.k2-rowbox-row`, `.k2-rowbox-box`,
  `.k2-rowbox-c` with `data-state`; copy the recipe `row-box` as rendered at
  the width you draw, its grid columns included) and mark the editor
  `data-v2="RowBox"`. `shoot.mjs` warns on a state on the box or row instead
  of its cell, a line between rows, and a cell at a corner of its box without
  the box's inner radius.
- **The structure it will have.** One root per screen with a short scope
  class (`.ao`), short class names for its blocks. Draw the frame at the
  sizes of `Workspace`, `Nav`, `Pane` and the head `Bar`. Mark every block
  that will be a primitive with `data-v2="<Part>"` (`data-v2="Menu"`,
  `data-v2="Avatar"`, `data-v2="Chip"`), with the props that matter after
  it (`data-v2="Notice tone=note"`, `data-v2="Row yours"`; a list's group
  heads `data-v2="ListGroup"`, its rows `data-v2="Row"`, which the rhythm
  check of `shoot.mjs` reads): the port swaps
  exactly those and keeps the rest as markup.
- **Text-edge rhythm.** Marked list group heads keep a fixed 43 px box (the normal
  one-line `ListGroup` size), with only quiet text-link actions, no button
  or hint inside. `shoot.mjs` measures visible first/last text lines:
  before a head ≥ 1.5 × the median gap between adjacent rows in a group,
  after it ≤ 0.75 ×; heads in one list differ by at most 1 px. The same
  rule covers padded rows and centred 44 px table rows (look rule 6).
  Detail sub-heads use 16/4 spacing; the hero has its
  primitive's padding (`Band` 12/12, `Figures` 16/16), section heads the
  main/context primitive values (look rule 9).
- **Marks for large-app checks.** Mark the frame `data-v2="Workspace"`,
  content columns `data-v2="Pane"` (also `"Pane detail"`), and the phone
  head `data-v2="Bar head"`. Menu, short location and `data-v2="Tabs"`
  share that one 44 px row, as in the starter; do not stack a second bar.
  Mark navigation `data-v2="Nav"`, each entry (including a fold's toggle
  and children) `data-v2="Nav.Item"`; an optional `"Nav.Label"` wraps its
  name, `"Nav.Count"` its count. A short domain hint may be a quiet 12/16
  second line marked `"Nav.Hint"` (port: `NavItem hint`); no paragraph or
  group description/worded action.
  `shoot.mjs` warns on repeated names in
  one nav, including hidden entries and ignoring counts and icons.
  Mark an amount chip `data-v2="Chip amount=in"` or `"Chip amount=out"`:
  inside a `tr` or `data-v2="Row"` in a `table` / `data-v2="Table"` it
  warns; table amounts default to plain tabular numbers. An app with an
  approved money-direction language may use amount chips in the row's
  type and weight, never larger. Silence this warning only for that exception with
  `data-v2="Chip amount=out direction-language"` (also `in`) on the chip,
  or `data-v2="Table direction-language"` on its enclosing table. The
  mockup sets `--k2-amount-in` / `--k2-amount-out` and draws out as a mark;
  a port uses `Chip amount variant="mark"` and sets no token: the host
  sets them on its v2 scope (look rule 4). The
  opt-in records approval; it does not grant
  it or check the colours, size or weight. At phone widths it warns
  on stacked head `Bar`s or two full-width 44 px rows before the content
  panes. These are `console.warn` diagnostics, like rhythm and row type;
  they do not stop screenshots. Missing marks can hide a finding.
- **Content link marks.** References are quiet underlined value links;
  overview numbers have a quiet “›” only to a target elsewhere. No link
  inside a linked row, and each thing linked once per screen (see
  [content links](look.md#content-links)). Mark rows `data-v2="Row"` and
  their whole-row opener `data-v2="Row.Link"` (also for a stretched link
  drawn with CSS). An `a` ancestor, `k2-row-open`, a link covering the row
  or a generated absolute inset-zero link surface also identifies it;
  `data-v2="Row href=/records/42"` explicitly names a linked row.
  A navigation button inside it carries `data-v2="Button href=/people/7"`
  or `data-href="/people/7"`; a plain button for an in-place deed stays
  unmarked. Mark overview number links `data-v2="Figure.Link"` or put
  them inside `data-v2="Figures"`. `shoot.mjs` warns on extra `a[href]`,
  `[role="link"]` or marked navigation buttons in linked rows, and on a
  marked overview link containing “›” (or any link ending in “›”) whose
  fragment resolves to an existing page ID. Hidden links are ignored;
  missing marks or opaque script navigation can hide findings. These
  non-fatal `console.warn` checks do not infer missing targets or repeated
  destinations; review those in the screen itself.
- **Thread and overlay marks.** Mark the history's scroll container
  `data-v2="Thread"` and its chronological entries `"Thread.Entry"`
  (oldest first, newest last). If the scroller is nested, mark it
  `"Thread.Scroll"` instead of guessing a class. A composer stays outside
  the history, marked `"Thread.Composer"`. This is a mockup role, not an exported v2 component: the
  current recipe draws the missing thread/bubble parts in `Canvas`.
  `shoot.mjs` warns when a thread opens more than 2 px from the bottom
  unless its newest entry is fully visible at the bottom. For a reverse
  flex scroller, bottom is `scrollTop=0`; DOM order still stays oldest first.
  Mark a floating primary `data-v2="Button primary floats"` (the starter's
  `.fab` also counts), an open sheet `"Sheet"`, and a dialog `"Dialog"`;
  native `dialog[open]` counts too. Hidden or closed surfaces are ignored.
  The floating button must give way while a sheet/dialog is open or a thread
  composer is present, including
  on the phone: intersecting boxes warn even if a backdrop covers the FAB.
  Both checks use non-fatal `console.warn`, like the other layout checks.
- **SSR first, later loads only.** The server fills every initial table,
  list and record: no client-side first load and no loading state on first
  paint. A mockup never draws a first-paint loading screen. Its loading
  scenes represent later loads: filter/source/page change, explicit reload,
  opening a detail inside an island, or retry. Quiet refetches after a save,
  a timer or a live invalidation keep content visible, with no placeholders.
  Use `#refetch` for a quiet scene; reserve `#loading` for replacement scenes.
  Load-more keeps existing rows and appends placeholders after them; an
  empty result stays empty while loading again, with no guessed rows.
  Set `data-v2-load="later"` on the loading scene's body or data region
  (`#loading`, `#loading-detail`).
  Each replacement of a nonempty result shows placeholders in its exact shape:
  same rows, heights, columns, lead slots and reserved bands; nothing moves
  on arrival. In a replacement loading hash the `Pane` data area contains
  blank placeholders only: no visible real text, buttons, pagination or
  `ListGroup`s. App/nav chrome stays outside the data placeholders; marked
  `Nav.Toggle` / `Nav.Primary` controls stay reachable in the head while data
  loads (the loading-content check excludes those controls, not other
  buttons). The loading announcement is screen-reader-only.
  `shoot.mjs` warns on that real content. Reserve the bands that arrive
  later and mark what follows with a unique `data-v2-anchor="rows"`
  (the starter also has `"detail-body"`). In one run include `default,loading`
  and `detail,loading-detail` (either order): matching layouts compare at
  each width/theme, with coordinates relative to the owning `Pane`.
  `shoot.mjs` also compares these geometry marks in DOM order per pane:
  `data-v2="Row"` for every data/placeholder row (count and each height),
  `"Table.Column"` on each header cell (x and width), `"Mark"`, `"Avatar"`
  or `"Loading.Lead"` on each lead slot (count, x, width and height), and
  `"Band"`, `"Section"`, `"ListGroup"` or `"RecordHead"` on reserved
  bands/sections (count, y and height). `Table.Column` and `Loading.Lead`
  are mockup roles, not component exports. Mark both loaded and placeholder
  counterparts; keep pane order stable. Responsive `display:none` boxes
  are skipped; held `visibility:hidden` boxes still reserve measurable
  space. The starter marks its held geometry beneath blank shapes.
  Differences above 1 px or missing counterparts produce non-fatal
  `console.warn` diagnostics with the first differences, like the existing
  anchor check. Include both states in one run; missing marks can hide drift.
  Use `Loading` (with the rows' slots), `Table loading={{ rows, lines }}`, `Facts loading`
  and `Cells.Cell loading` where their shape fits. Query `initial` seeds SSR;
  `refreshing()` retains data but does not distinguish quiet refetch from
  replacement. The screen owns that decision. `loadingMore()` means append
  placeholders after `pages()`. An empty first page belongs in `initial.pages`
  (not zero pages). Query snapshots retain values for replacement geometry;
  table lead shapes, whole-pane blanking and unknown result sizes are gaps
  to name, not invented props. See
  [loading limits](look.md#loading-without-real-content).
- **Load-more and empty-reload proof.** For `default,loading-more` (or
  `detail,loading-more-detail`, either order), mark the result region with a
  unique `data-v2-anchor` in both scenes and `data-v2-load="more"` while
  appending. Mark every retained `data-v2="Row"` with a stable unique
  `data-v2-row-key`, and every appended `Row` with `data-v2-placeholder`.
  `shoot.mjs` compares retained keys/order, visibility and x/y/width/height
  within 1 px, and warns if placeholders precede or overlap retained rows.
  For an empty result loading again, put `data-v2-result="empty"` and
  `data-v2-load="later"` on its data region; the empty message stays visible.
  Any measurable `Row` with `data-v2-placeholder`, or a `Loading` block in
  that region, warns. These marks describe mockup scenes, not component APIs.
  Missing marks or an omitted comparison scene can hide findings.
- **Behaviour is not designed anew.** Menus, dialogs, popovers, form
  fields, pickers, toasts, focus rings and long lists are drawn in their v2
  look (take it from a recipe or the UI pages in Fibel) and marked.
- **Real, dense data.** Neutral example names (`example.org`), the states
  the screen has: empty, loading in the shape of what comes, failed, and the
  worst case (long names, unbreakable addresses, huge counts). Chinese text
  and emoji draw from the system's fonts: where the images are taken, install
  Noto Sans CJK and Noto Color Emoji, or name those cases as unchecked.
- **The real fonts.** Load the font faces (`@k2b/ui/fonts/onest.css`) and
  the symbols (`@k2b/ui/icons/tabler.css`) beside `v2.css`, as in the
  starting point below. Take every screenshot only after
  `await document.fonts.ready`: a mockup in a fallback font measures
  differently, and its side-by-side proves nothing.
- **Every width, inside the frame.** Frames at 390, 1024, 1440 and 1920 px,
  light; dark only where it differs. The screen stands in the app's real
  frame (its sidebar, its head), never on a bare page.
- **Only what can be built.** No effect, data or interaction that has no
  way to be built exactly so. A mockup is a promise.
- **Published for review.** Put it where the reviewer can open and comment
  on every frame: number the frames (`01-list`, `02-detail`) and caption
  each with a title of a few words (at most 60 characters) and at most one
  sentence (at most 160). Where the gallery reads a `captions.txt`, it is
  one block per frame, blocks split by a blank line:
  `01-list: Liste heute` on the first line, the sentence on the second.

Start from the kit beside the skill, not from an empty file:

- `mockup/starter.html`: the frame of an app (sidebar, list with its
  statement, detail with a tinted head) at the system's numbers, with every
  state behind a `#hash` (`#empty`, `#loading`, `#failed`, `#worst`,
  and `#detail` for the open detail on the phone, combined as
  `#worst-detail` for its worst case). It loads the
  styles and fonts from a CDN at a pinned version, so it works in any
  project; point the links at `node_modules/@k2b/ui/dist/` instead when the
  package is installed.
- `mockup/shoot.mjs`: `node shoot.mjs screen.html shots --states
  01-list=default,02-empty=empty,03-loading=loading,04-failed=failed,05-worst=worst`
  takes every state at 390, 1024, 1440 and 1920 px after
  `document.fonts.ready`, named by the frame's number, and stops with exit 1
  when the text faces or the symbols did not load. It needs Playwright, pinned so every
  agent sees the same rendering:
  `npm i -D playwright@1.65.1 && npx playwright install chromium`. A state for one width only takes `--widths`:
  `--states 06-detail=detail --widths 390`. Chromium stays the default;
  test infrastructure can select `--browser chromium|webkit` and use
  `--endpoint <ws-url>` to connect to a running Playwright server. The script
  serves the mockup's directory read-only over loopback HTTP for the run, so
  a browser in a container with host networking can load its files too.

**Let the data make room.** The starter measures the table's full names
after `document.fonts.ready` and on resize. If they would be cut with
the code column in place, it hides that lesser column whole; it restores
the column when the names fit again. Measure before fitting names and
before taking screenshots. Table names and list titles wrap between words
and are never cut: two lines are the aim, a longer name wraps on. Only a
word wider than the whole line wraps inside. In a port,
mark the lesser `Table` column `drop` for its phone behaviour; when data
needs the room at other widths, the owning screen chooses which columns
to pass. `drop` itself is a phone rule, not a content measurement.

**Carry the app colour into the port.** The mockup's root stands for the
host's v2 scope; it sets the app colour and readable ink there, where the
package derives `--k2-app-text` and `--k2-app-tint`. The current package's
`--k2-app-tint-mix` is 7 % on the surface in light and 18 % in dark.
In Cloud, declare `appearance.accent` in `defineApp` and use
`Layout ui="v2"`: the layout resolves the app's appearance, supplies its
readable ink for each theme, and Cloud's stylesheet maps them to the v2
scope. Do not copy the mockup's token assignments into port CSS.
For a page whose colour comes from data, use
`Workspace accent={pageAccent(color)}`. For another app's rows, use
`List color` or `Table color`; they set the owner colour and let v2
derive its tones. `Row` has no owner-colour prop. Outside Cloud, the
host template owns the v2 scope and its colour, never the port stylesheet.

Before you show it, clear [the 12/10 bar](gold.md) and run its self-review.

## 3. Port it

Run `node node_modules/@k2b/ui/skills/k2b-ui/port/check.mjs` in the app's
folder first (in the Cloud repository, from the application's package:
`node ../ui/skills/k2b-ui/port/check.mjs`). It says "Ready to port", or it
names the earliest version that the port and the recipes need and the
names that it did not find. It compares the version and searches the
declaration files for names; it proves no export and compiles no recipe.
Until then the mockup is the work.

The approved version is the specification. Take its structure, density and
values as they are; reinterpret nothing and improve nothing on the way. A
change you think is better goes back into the mockup and through review.

- **Frame from primitives:** `Workspace`, `Nav`, `Pane`, the head `Bar` or
  `Tabs`, `Pane status`. One rule wins over a mockup: a head that only says
  where you are (a path, a search) is left out; the active sidebar entry
  shows the place. Follow the [rules for main actions](rules.md#the-main-actions).
  Use `Nav primary` to create an entry. Put the open record's main action
  in its header as a tinted primary button. On the phone, pass the current
  action to `Workspace primary` so it floats above the content.
- **The body is a `Canvas`** with the mockup's markup as JSX, in
  `<screen>.port.tsx` (or the screen's file), and its CSS in
  `<screen>.port.css`. The CSS starts with a comment that names the mockup
  and its version and lists the values without a token. Everything stands
  under the scope class; it reads `--k2-` tokens only, never names a `k2-`
  class and never sets a `--k2-` token (the repository's checks fail
  otherwise).
- **A mark that names an exported part becomes that part:** `Button`,
  `Menu`, `Popover`, `Dialog`, the fields, `Avatar`, `Mark`, `Icon`,
  `Chip`. Keyboard, focus and screen-reader behaviour come from them,
  never from the port. A mark with a dotted role (`Row.Title`,
  `Table.Column`, `Thread.Composer`) is a measurement mark for
  `shoot.mjs`: it names no part and stays markup.
- **The root of each component that a port file exports carries
  `data-port`**, and the screen places it inside a `Canvas`.
- **The server renders the first view** with its data: no loading indicator
  on first render, no layout shift, the same page after a reload or back.
  Run axe at 1440 and 390 px: no violations.

## 4. Done is a side-by-side

One image per screen and width (390, 1024, 1440): the approved mockup left,
the built screen right, same width, light, inside the real frame. There is
no visible difference; anything left is named and explained in the pull
request. Without an approved mockup, a new or rebuilt screen does not go
ready.

## 5. Lift what repeats

Landing never waits for a lift. Afterwards, a block that repeats in the
ports of three or more apps becomes a primitive or a default of one in
`@k2b/ui/v2`, and the same change moves those ports onto it, with
screenshots before and after that are equal to the pixel or explained.

- The usual lift is a leaf that sits inside a port's markup: a state's dot
  and word, the figures of a statement, a thing's mark. A composite layout
  (a statement's lead, a row's columns) differs per app and stays port CSS.
- The library keeps its type roles and semantic tokens: a port's
  off-system number does not become a default; the difference is named.
- A primitive is not changed for one port. Name what is missing with a
  `// k2b-ui gap:` comment instead.

## Without a mockup

- A small change to an existing screen (a field, a column, a state) needs
  no mockup of its own: build it in the screen's own way, as markup in its
  look in a port, from primitives elsewhere.
- A new screen without an approved mockup gets one first. Until then,
  anything built is a draft: start it from the closest
  [recipe](recipes.md) and [the look](look.md). A draft can show an idea or
  serve as the base for the mockup; it does not go ready.
