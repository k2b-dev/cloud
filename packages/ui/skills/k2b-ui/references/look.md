# The look

Use this reference for dimensions and colour. Check the package's v2
tokens (`tokens.ts`) and stylesheet (`v2.css`) for exact values.
Follow [screen rules](rules.md#before-building-a-screen) for composition.

## Before you write code

### 1. Write the screen brief

Write it into the pull request (and into the recipe, if you make one)
before the first line of code. Without a brief there is no screen.

```text
Screen:      <app> · <screen>
For:         <who> uses it to <job>, <how often>
Top three:   1. <the one thing that matters today>
             2. <second>
             3. <third>
Secondary:   <what can wait, fold or move to the detail>
Eye path:    <first> → <second> → <third>
390 px:      <what the phone shows, in order>
1024 px:     <what gives way: drawer, dropped columns, context below>
1440 px:     <the default layout>
1920 px:     <what the large screen adds: a context column, a two-column
             detail; never a wider list>
Identity:    <where owner colour and data help>
```

### Screen wording

Use the terms people see in their tools. Keep Webhook, Commit and Route
when those are the features people use. Delete any sentence that merely
repeats a label or promises that everything is fine. Say what changes,
what can go wrong and how to recover.

### 2. Choose a starting point

Follow [the approval process](mockups.md#from-brief-to-approved-screen).

### 3. Feed it the worst case

Before ready, render the screen with worst-case data and look at it at
390, 1024, 1440 and 1920 px:

- names of 60 characters and of one letter; an address with no space;
- right-to-left text, Chinese, an emoji with a joiner;
- amounts of ten digits and below zero; a count of 0 and of 12,345;
- a missing field (no picture, no date, a deleted person);
- an empty list, one row, and a list of 2,000 rows;
- every state the screen has: loading, failed, empty, filtered to nothing.

Nothing may be cut without "…", overlap, move when data arrives or leave
half the screen empty.

### 4. Review the screen

Apply the [review checklist](gold.md#review-checklist) at all four widths.

## The rules

### 1. Figures

First check [whether the page takes one](rules.md#numbers-above-a-list).

`Figures` uses 600 30/34 with −0.01em tracking. The label uses body
type at 400 14/20. Its `Spark` is 56 px tall with 6 px bars, 3 px gaps
and a 1 px radius. Row and column gaps are 12/24 px in the main group
and 12/32 px outside it. At pane widths up to 600 px the main group
fills the row. The trend stays beside the figure with 4 px bars and
2 px gaps. Secondary figures move below. Use 16 px vertical padding
for `Figures` and 12 px for `Band`.

### Content links

Every value that points to something (a person, contract, place, document
or address) is a link: `Text href` keeps the text's ink. Link the value, not
its label; do not turn it blue or give it a button frame. A value with no
destination stays text.

This is the one rule for the line under a link:

- **Alone:** a link that is the whole value has no line at rest. The line
  comes under the pointer and with the keyboard's focus, and nothing moves.
  This holds for a value or the end of `Facts`, the quiet line, facts and
  identifiers of a `RecordHead`, a table cell, a line, the time or the end of
  a `Row`, the start and end of a `Bar`, the shortcut of a `FilterBar`, the
  foot of a `Board`, the name and the sums of a group of rows, and the quiet
  line of a step.
  A symbol, a mark, an avatar, a dot, a chip or a button beside the link does
  not count, and neither does the comma between two links.
- **In a sentence:** a link with words beside it keeps its quiet line, also in
  the places above ("Felix Thal · today, 09:42"). Any other part or element
  beside the link counts as words, whatever it holds, because its words can
  come later (`<Text muted>Order by</Text>`, `<span>·</span>`). So do links in
  Markdown, notices, empty states and hints.
- **In a `Text` or an `Inline`:** the place around it decides. In a fact
  `<Inline><Avatar … /><Text href …>` is alone; the same `Inline` inside a
  notice belongs to its sentence. Two links in two such parts, or one in it
  and one beside it, keep their lines.
- **Anywhere else:** a link whose place no part of the design system knows,
  such as an element of the application or a column, keeps its line.
- **A row that opens:** the title of a `Row` with `href` or `onOpen` has no line
  at rest. It shows while the pointer is where a press opens the row, and with
  the keyboard's focus. Completed tasks stay struck through and get no second
  line.
- **Without a mouse:** where the main pointer cannot hover, a link alone keeps
  its quiet line, because no pointer can bring it. A row that opens still has
  none: the whole row is the target. The device decides, not the width. A
  laptop with a touch screen counts as a mouse.
- **Forced colours:** every link and every title that opens has its line at
  rest.

The parts decide this. An application adds no line and hides none in its CSS:
put `Text href` straight into the place. Only ported markup, whose elements
no part knows, says it itself: put `data-link-alone` on the element that holds
the link when the link is its whole value, such as
`<dd data-link-alone=""><Text href={url}>{name}</Text></dd>`. Never put it on an
element that holds words.

The first column of a `Table` is the name of the row. The table sets it in
weight 500, also where the rows open nothing, and the first line of the phone
rows too. Never wrap the name in strong text (`v2-table-names` reports it). With
`open` the name has no line at rest. The line shows while the pointer is where a
click opens the row; the keyboard's focus shows its ring alone.

Every overview number leads to what it counts with a quiet “›” after it.
These limits apply to both rules:

- A state is not a reference: keep its dot and word in its tone, including
  a state count or `Chip`. Never turn it into a link. The enclosing tile
  or its head carries the target and quiet “›”.
- No “›” when its target is already visible on this page, such as a count
  whose list stands right below it. Keep that number plain.
- No inner link in a row with its own `href`: the row is the link. Keep
  references inside it plain, including navigation buttons. Ordinary deeds
  such as a menu, selection or editing in place may remain.
- Link each thing only once per screen. Choose the most useful place;
  later mentions stay text. A summary and its `Section more` must not both
  link to the same list. Controls that close/cancel or offer a deed are
  not extra content references.

Use the real APIs: `Cells.Cell href` stretches its label's link across
the cell and draws a quiet chevron at the end; put no reference links
inside it. `href` and `onNavigate` make the number of `Figures`, of a side
figure, of a `StatusRow` lead or fact and of a `TileStat` a quiet “›”
target; a `status` (or `yours`) keeps it plain, since a state is no
reference. A secondary `Figure.link` (`label`, `href`, `onNavigate?`) draws
quiet words followed by “›” beside the value; a number's own `href` comes
before it. In a mockup or an approved `Canvas` port, draw the number link
and its quiet “›” without changing its type or reserved room.
`Section more` is the one way to a fuller list elsewhere, with its `href`;
omit it when the whole target is visible here.

### 2. The app's colour says whose thing it is

The shell's tint (page background, rail) says where you are. The app's
own colour, the owner colour, marks what belongs to it: the number of
`Figures` and its chart, the open row, the current tab's underline, the current
sidebar entry and the head of the open object. It is never decoration.

Use the owning primitive's semantic colours.

| Tone | Mix | Used for |
| --- | --- | --- |
| tint (`--k2-app-tint-mix`) | 7 % on the surface; 18 % in dark | object head, open row, current sidebar entry |
| ink (`--k2-app-text`) | host's readable ink, else 80 % with black; 55 % with white in dark | number of `Figures`, current entry, open row's name |

Rows of another app on your page carry that app's colour, not yours.

A page about one thing with a colour of its own (a place's visitor page)
speaks in that colour: `Workspace accent={pageAccent(color)}` takes it from
data, and the same tones follow from it, readable by computation (see
`primitives.md`).

### 3. Data in rows

Follow [screen states](rules.md#before-building-a-screen) inside charts.
Keep at most one useful data picture in a row. Preserve space for the name.

- [Ticks](primitives.md#ticks) uses up to 140 px. Bars shrink from 4 px to
  1 px with a 1 px gap. Heights are 12 px for ok, 14 for warn, 18 for bad
  and 4 for none. Open slots have an amber outline. The mix is 45% in
  light mode and 62% in dark mode with an extra lift on selected rows.
- `Spark` draws chronological bars and emphasizes the latest value.
  Use `Chart` from `@k2b/ui` for a line series.
- `Avatar.Stack` uses 20 px faces with 2 px overlap and a remaining count.

Reserve red for problems and destructive actions. A column of numbers stands right-aligned in tabular
figures (a `Table` column with `align: "end"`, a row's end, a total), so its
digits line up. Everything else keeps proportional figures: names, numbers
in text columns and counts in tabs, section heads and reactions.
With Onest a
tabular "1" leaves a gap that reads as a space.

### 4. Rows keep one height

In a table a row normally is one line: `--k2-h-row` (40 px), or
`--k2-h-row-mark` (44 px) with the thing's mark. A list beside its open detail (a
queue, an inbox) shows two lines on the desktop: the name, then its meta
joined by "·". See rule 11 for compact tables. The two texts of a table cell
(`{ lines }`) stand in one line as soon as the table is 80 px wider than its
columns, else under each other in rows of 52 px, all rows alike. A cell holds
at most two facts.
Descriptions belong in the detail, not in the row.

Each line of a row has ONE shared text baseline, across its cells and its
end. Icons and marks centre on the text (its x-height or line centre),
never on a different font's box. Multi-line cells keep their own lines;
compare first lines, not a second line to a first.

Use up to three meaningful colours and two styles per row. A style combines font, size and weight
(a name in 500 and the rest in 400, or a 13 px line over a 12 px meta
line). Only a row of a `Table` may have three, and the table sets them: the
name in 500, a quiet second line at 12 px and every other cell in 13 px at
400, also in its phone rows. Colour works inside them: quiet for what recedes (units, meta),
one state colour for what stands out. An accent is colour OR weight, never
both: "2 damaged" is red in 400, not red in 500. Keep units the same
size, only quiet. Numbers in a column (a table's end column, the time or
amount at a row's end) use tabular figures, which are not a new style. A
title, a sentence, the number of `Figures`, a date in running text or in a text
column, and a count that stands alone use the font's own proportional
figures: a tabular "1" leaves a gap on both sides. Codes such as `B-05-1`
and `EP-2023` use the row's font and size, with proportional figures, also
in a table. Monospace is for reading or copying sign by sign, such as
a `Facts` value with `mono` and `copy`, not for another voice in a row.

An amount in a table defaults to a plain right-aligned number in the row
font, with tabular figures and its sign. If direction needs colour, use
colour OR weight, never both. `Chip amount="in"` or `"out"` normally marks
a single amount in a head or headline. One exception: an app with an
approved money-direction language may use amount chips in rows. A table
and its phone form draw every one of them as an arrow and the number in the
direction's colour, without badge or circle; in a list they stay a badge, or
with `variant="mark"` an arrow in a circle. Both keep the row's type and
weight, never larger, so colour adds no type style. The host sets `--k2-amount-in` and
`--k2-amount-out` as readable inks for each theme; the badge derives a 10%
tint. Without them, incoming is text on the surface and outgoing secondary
text on n100. The arrow names the direction in the inherited locale.
Mockups opt in with the [direction-language mark](mockups.md).

Codes and names stay whole: never `EP-20…`. For a long table name, use
free width first (the opening `Table` column has it, `rest` names another), then drop a secondary column,
then wrap between words. This exception takes precedence over the normal
one-line table row. Two lines are the aim; a longer name wraps and is
never cut. One word wider than the whole line may wrap inside.
The starter measures its names after fonts load and on resize, and drops
the code column before a name would be cut. In a port mark that lesser
`Table` column `drop` (the primitive's phone rule); data-dependent hiding
chooses the columns from the data in the owning screen, without table CSS.
A `Table` column with `wrap` does this: it breaks between words, never
cuts, and the row grows with the name.
A number is never cut. A two-line list row uses its two styles for its two lines (the name,
then `--k2-t-meta`, 12px/16px), so use a consistent icon and words in the same style. `Row`
has 8 px padding above and below, a 20 px name line (`--k2-t-row`), and a
52 px minimum for two lines (`--k2-h-row2`); its content and hairline can
make it taller. The starter keeps a 56 px minimum on the phone. List titles
follow the same rule: they wrap between words, two lines are the aim, a
longer title wraps and is never cut. `Row` does that with one and two
`lines`. A three-line row keeps its 72 px unless `wrapMiddle` lets a note
grow. A fixed-height virtual row keeps its slot. Both cut the title to one line (the full text still names the
row), so choose fewer lines or no virtualization where it must stay whole.

In multi-line rows an amount (`time`) and its action keep separate aligned
columns, beside the title on desktop and phone; neither stacks under the
other. Reserve their widths from the largest real values. `Row` does that:
a two-line row with a time or amount keeps its action in its own column
at every width, and three-line rows also reserve that column without a time,
so marks and text never overlap. One-line rows and two-line rows without
a time keep their deed under the text on the phone; a two-line row with
`actionBeside` keeps it beside the text.

A row chosen for pairing uses `Row select={{ selected, mode: "tint" }}`:
`selected: true` gives the whole row `--k2-blue-tint`, with no checkbox and
no added border or box around it. It is a selection, distinct from `current`
(the open record in app tint) and `tick` (a completed task). With `onChange`
instead of `mode` the row shows its selection checkbox. Do not use `yours`
to imitate selection.

### Loading without real content

Follow [later loads](data.md#later-loads) for state transitions.
The starter hides real content with `visibility: hidden`, `inert` and `aria-hidden`, and draws only
blank measured placeholders over its reserved layout.

`Loading` supplies blank rows (`rows` or `groups`, `lines`) with the slots of
the rows that will come (`lead`, `action`, `time`, `marks`, `end`);
`Table loading` keeps its column head (`loading={{ rows, lines }}`) and the
place of its group heads as blank bars, and `Facts loading` keeps its labels.
`Facts loading` and `Cells.Cell loading` hold existing values unseen, retaining
wrapping; keep previous values supplied when a replacement needs placeholders.
For a quiet refetch leave these `loading` props off.
Table placeholders have no per-cell lead shape prop. These primitives do not blank
every label in a whole page. Name that gap if the entire data area must be
a skeleton; never claim their `loading` prop hides all headings or labels.
`StatusRow loading` is a reserved busy indicator in chrome, not a result
placeholder; it does not replace the shaped loading area.
For `shoot.mjs`, mark list/detail bodies `data-v2="Pane"`; it warns on
visible real text, buttons and `ListGroup`s in replacement loading scenes.
See [data](data.md) for the first page, retained results and paging.
Mark replacement loads `data-v2-load="later"` and rows, columns, leads and bands
as described in [mockups](mockups.md#2-build-a-mockup-that-ports). Compare
loaded/loading states in one run: `shoot.mjs` warns above 1 px of drift.
Load-more and empty-reload marks and checks are in the same mockup guide.

A `RecordHead wrap` in a head bar shows its full name at every width.
The head grows with the name, with the same height before and after
hydration. Break between words; break a token only when it cannot fit.

### 5. The open object has a tinted head

Use one left edge for the title mark, facts, description, checklist,
attachments and activity. Avoid nested insets. Align a completion control
with the first line of the title. Check a wrapped title in every control
state. Use the owner tint for the head.

On desktop and phone, names wrap between words. A word wider than the line ends in an ellipsis. The heading and tooltip keep the full text. In a pane's `head`,
`RecordHead` folds actions into "…" first when the name needs more than
two lines. In a head `Bar`, use `RecordHead wrap` to allow multiple lines.
For long generated titles only, `clampName` limits either heading to two
lines and shows the full text in its tooltip.

- `RecordHead`: 20 px above, 18 px below, `--k2-edge` at both sides;
  on the phone 14 px above and below;
- its sign as a 40 px mark (radius 6 px), the name in 600 18px/24px and
  one meta line under it (12px/16px, muted);
- three key facts (four at most) as label over value: the label 12px/16px meta, the value
  500 13px/20px (the row step), 3 px under the label, 36 px between the
  facts and 12 px between wrapped rows, 16 px under the name. On phones
  use 12 px row and 16 px column gaps, 14 px under the name. Fit two facts
  per row where possible. An unbreakable value can take the full row.
- a problem stands right there in red: its icon, one line in weight 500
  and a 12px/16px reason under it ("No values since 10:40 ·
  Timeout after 15 s");
- Keep 6 px between actions. See [frame and actions](rules.md#before-building-a-screen).

### 6. Two line weights

Resolve `--k2-line` and `--k2-line-subtle` from the theme. Extend columns
to the available edges and height. Keep scrollbars within existing insets.
Use one continuous boundary between regions. Separate ordinary `Pane side`
sections with space. Use a divider only for a separate block. Avoid lines
beside distinct surfaces, thick colour strips and grey heading bands.

- The clear line (`--k2-hairline`) separates what must be told
  apart: a head from its content, a column head from the rows, a list from
  its detail, one section from the next, a frame.
- The quiet line (`--k2-hairline-subtle`) separates adjacent rows of a list.
  A current or selected row parts by its tint alone: the lines above and below
  it lose their ink and keep their place. The clear lines beside it stay.
- A table has one line of its own (`--k2-table-line`) between its rows and
  between its columns: the text's colour at 7 percent over the ground of the
  cell, 9 percent in dark. It shows equally on white, under the pointer, on a
  chosen row and on the open one. No line stands beside the selection boxes or
  a row's shortcuts. A table inside a `Group` draws no lines.
- Lists and tables, including grids, end without a line. The head of a group
  has the clear line under it, in a list as in a table, also under a closed one
  at the end. The day of a history has none.
- Never two lines at one edge. When a table follows a head block, `StatusRow` or `FilterBar`
  directly, its column labels belong to that block: no line above them,
  one below.
  A toolbar draws no line, even on a phone.
- For the final action row see [popover footers](primitives.md#overlays-dialog-menu-popover-toast).
- Only a bar of tabs keeps the line under its tabs.
- Standalone tabs (`Pane head` tabs, `RecordHead tabs`) sit 9 px above the
  active tab's 2 px mark. In a head `Bar`, centre tabs and controls together,
  including the main action. In both layouts the active mark sits on the line, name and
  count share one baseline, and a symbol centres on the words' line.
- Follow [search layout](list-queries.md#search-above-a-list-or-table).
  Desktop search is up to 420 px wide and 36 px high. Leave `--k2-edge`
  above and at both sides. Leave 12 px below. Use a 9 px radius and 14 px type.
  On phones give search its own row at the height of the dropdowns.
  Leave 12 px above and 8 px below.
- A `Notice` that stands first under a pane's head meets the head: its tint is
  the edge, and the head draws no line above it.
- A head without a ground of its own, such as the day of a history, parts by
  air, measured **text edge to text edge**:
  last row text bottom → head text top is at least **1.5 ×** the median
  row text bottom → next row text top; head text bottom → first row text
  top is at most **0.75 ×** that row gap. Use the first and last visible
  text lines, including a row's meta line, never its padding box. Compare
  adjacent rows within a group; the first head has no preceding-row test.
- Example with 8 px-padded `Row`s: row gap 20 px, before-head
  gap 32 px (1.60 ×), after-head gap 12 px (0.60 ×): both pass.
  Example with 44 px centred-text table rows and 17 px text boxes: row
  gap 27 px, before-head gap 41 px (1.52 ×), after-head gap 18 px
  (0.67 ×): both pass. The same padding does not give the same ratio.
- Every group head is **36 px high** on a light ground (`--k2-group-ground`)
  with the clear line under it, in `List`, `VirtualList` and `Table`, also on
  the phone and also the first one. Its name has row type in regular weight and
  stays on one line, its count stands quiet beside it. The ratios above do not
  apply to it. An action is a quiet text link on the same line; no button or
  hint line inside the head. `ListGroup action` puts it at the end of the line,
  `TableGroup.action` after the name and count; its small size comes from the
  place. Sections follow rule 9.
- The day of a history (`Digest day`, the groups of a `VirtualList` with
  `loadingShape={{ lead: "timeline" }}`) keeps its own look: row type in 600 and
  quiet, 16 px above and 6 px below, without a ground or a line.
- A **detail sub-head**, inside a detail column's section, has 16 px above
  and 4 px below. It is not another section head or a hint inside one.

### 7. Colour only for problems

An OK state on its own is normal: a small grey dot and the plain word in normal ink, without a
ground ("● Delivering"). A warning is an amber dot with its word in amber,
in the row's weight; a failure a red dot with its word in red, also in the
row's weight. Colour and mark carry the state; a paused or empty
state a grey dot with a muted word. No green chips, no tinted pills for
OK, no chip in every row.

### 8. Six type roles

`Text` exposes meta, row, body and lead. Message previews and `Figures`
use their own roles.

| Step | Value | For |
| --- | --- | --- |
| meta | 400 12px/16px | labels, counts, times, captions |
| row | 400 13px/20px | rows and most text |
| preview | 400 12.5px/20px | message preview |
| body | 400 14px/20px | reading text, section heads (600) |
| lead | 600 18px/24px | the open object's name, a phone title |
| figure | 600 30px/34px | the number of `Figures`, on the [few pages that take one](rules.md#numbers-above-a-list) |

Numbers in a column use tabular figures; a figure that stands alone does not.
A count is meta text, never a heading.
Words in the same place keep their size in every state. For the colour of a
state see [rule 7](#7-colour-only-for-problems).

### 9. Dense, not busy

- Head 56 px; a toolbar under it `--k2-h-bar` (40 px); a table's column head 36 px
  (`--k2-h-columns`), quiet meta words over one clear line.
- Detail `Section`: no outer top padding, 8 px below; its head has a
  `--k2-h-status` minimum (52 px), 8 px top inset and no bottom inset,
  centred body type in 600. A long title grows the head. In `Pane side`,
  the section has 12 px above and 4 px below, a `--k2-h-control-small`
  head (28 px) with no vertical inset and row type in 600. Facts as a
  grid with a 116 px label column (104 px on the phone), 8 px between
  rows, 16 px between label and value; feed entries 7 px above and below.
- Use plain section titles without leading icons or coloured tiles.
  Align quiet counts and dates to the title baseline. Allow up to two
  quiet actions on the right.
- Text edge 20 px, 16 px on the phone.
- More information per screen than a classic admin page, but each fact
  once.

### 10. Settings are rows, not a form letter

A setting is its label and a one-line hint on the left and its value at a
fixed width on the right (`Setting`), with its current state visible at a
glance. The settings of one topic share one card (`SettingsCategory`),
and nothing in a row moves another row. Never full-width fields
stacked one under the other.

### 11. The phone is dense too

- The menu button, the location and the page's views share ONE 44 px head
  (`--k2-h-tabs`), never two stacked bars. In the starter: menu → "Requests"
  → "Open / Done". Search has its own row below. The location is short;
  the views take the remaining width and overflow through `Tabs`, not a
  second row. There is one search place. The supported composition is a
  `Bar` with location and `Tabs` in an `Inline` in `start`, controls in
  `end`; do not add a separate `Pane head` for views. A standalone
  `Workspace` with a sidebar supplies the menu button and this 44 px row.
  The menu opens the sidebar as the existing navigation sheet, keeping its
  nodes and state. A host that already owns the phone bar marks the v2
  scope with `data-k2-host-search`, `data-k2-host-menu` or
  `data-k2-host-navigation`; its own bar remains the single menu, including
  inside nested `k2-ui` scopes. Use the navigation marker when the host
  offers neither search nor a page menu. The server sends the standalone
  head at its final height before any client script runs. A static
  mockup without the Cloud shell draws the same button and sheet
  (`#menu` in the starter).
  While a detail is open, its back/location takes the same bar and the
  list's views give way (`Pane back`), as the starter's `#detail` shows.
- The main action floats at the bottom right (48 px high); the end of
  every scrolling column keeps 72 px free, so the last row stands above it.
- Provide `phone(row)` for a compact table. Standard rows are 56 px.
  Row selection uses 68 px. `virtual.phoneRowHeight` changes them only where
  the text needs it. Personal layouts switch below 660 px.
  See [Table](primitives.md#table) for width rules and rule 1 for figures.
- An open object is the page, with its way back.

Between 1024 and 1280 px, while navigation is a drawer or collapsed, creating
stays reachable in the existing head row, without a second toolbar:
`Workspace primary` stands as an icon button right after the drawer's
button there, as in the sidebar's name row. Draw it so in a mockup.

### Long navigation

`Nav` owns scrolling its groups between the title and foot; do not add a
second scroller. Fold rarely used entries inside each group with a
`NavItem`'s `items`. A fold has no destination. Give it an `icon` for a rail. Keep every entry name
unique across the nav, including folded entries; use contextual fold
names such as "More teams". A group has only its label: no description
under it, no visible action word. Use `action: { label, icon, href }`
(or `{ label, items }` for its "…"): an icon button whose label is its
accessible name and tooltip.

One short hint line under a **nav entry** is allowed where its domain
needs it, such as "Documents we write"; never a description
paragraph. In the mockup it is a quiet 12px/16px second line of that entry.
Port with `NavItem hint`, also on a folding entry. Group-level description
lines and worded group actions stay forbidden.

A fold starts open while one of its descendants is current, at any depth,
or with `open` on the folding `NavItem`, including in server markup. Show that in a mockup with the active child
visible and `aria-expanded="true"`. A person can close it; that choice lasts
through model refreshes until navigation makes another descendant current.
Unrelated folds keep their visit state, with no persisted state between
visits. Navigation groups scroll. Only pane content has a vertical fade.

### Steps: a thing's way

An overdue step is `late`: an amber warning in the same 20 px mark, with
its reason in words. It never uses the completion tick. The reason may
wrap on the phone; the mark keeps its size and the joining line.

`Steps` has one equal column per step, on `--k2-edge`. Each step has
12 px right padding and a 4 px gap between its parts. Its circle is
20 × 20 px, round (`--k2-r-round`), with a 1.5 px n300 edge on the surface.
A 1 px n300 line joins it to the next circle, at 9 px from the top,
starting 20 px from the left. Done: n500 fill and edge, a white 12 px
tick. Now: a 2 px blue edge and an 8 px blue centre. Partial: n500 edge,
its left half n500, its right half the surface. Ended: a 2 px n600 edge
and an 8 px n600 square (1 px corners), its reason in words under it.
A meta with `href` is a link ([content links](#content-links)).

The label uses `--k2-t-row`, with 8 px top margin in addition to the gap;
future labels are subtle, done and now use normal ink, now in 600.
Meta uses `--k2-t-meta`. Where a step's words do not stand whole on one
line in its column (a narrow column, measured from the words, never a fixed
width) and on the phone, steps stack with a 12 px row gap;
each step is a row with an 8 px gap, no label margin. The line runs down
in n400, 1 px wide, at 9 px from the left, from 20 px down through the
12 px gap.

![Steps across a wide pane: done, done, now, future](../gold/steps.png)

### 12. Large screens use the room

From about 1680 px the list keeps its width (`--k2-w-list`, 432 px; up
to about 640 px only where its rows need it) and the open detail grows into
two columns under its one head:

- left, what it is: its chart, access, technical facts;
- right, who and what happened: people, alarms, history.

Build it as a `Pane.Split` of a `Pane` and a `Pane side` inside the
detail, after anything that spans both columns. A table without a detail
gets a context column (`Pane side`) beside it on a large screen.
Keep the list width while it has rows. With no matches, remove the empty preview and divider. Centre the
[shared state](primitives.md#states) across the available width.

### 13. Calm surfaces: light lines, no grey bands

The surface is white and calm; structure comes from type, one clear line
and air, not from grey grounds (only the heads of tables and of groups have one). A screen that stacks grey bands (a grey
section head, a grey hint row, boxed figure tiles) reads as an old admin
page even when every value is right.

A calm screen still needs a centre: the open object in [the app's
colour](#2-the-apps-colour-says-whose-thing-it-is) or the list, a clear step
in type and real data. Do not imitate depth with bevels, gloss or textures.
Add no colour without a meaning.

- **No grey bands.** A "next step" line stands on the surface. Two heads are
  the exception: a table's column head, quiet meta words (500 12px/16px, subtle)
  over the clear line, stands on grey (`--k2-n100`), and the group heads of
  tables and lists on a lighter one (`--k2-n50`), both half a step stronger in dark.
  A card's table keeps a plain head. Otherwise grey ground is only for
  state and furniture: hover, pressed, the sidebar's ground, the track of
  a segmented control, code.
- **Colour sits on the sign, not on the words.** A state that is fine
  shows its colour on its icon or dot at most; its words stay in text ink.
  Only a warning or a failure colours its word (rule 7). A column where
  every row says "ready" in green is noise: grey words, green tick.
- **Secondary keys stay on the name's line.** An article number or a
  code stands after the name in the row font, quiet (subtle), not on a
  second line of its own (names still follow rule 4 and are never cut). A reason after a
  state follows it as "· reason" in subtle type and gives way with "…".
- **Value choices are a segmented control.** A day or a period is
  `SegmentedControl`, never a row of coloured text links; switching views
  or panels stays `Tabs`.
- **Give the primary action a light tint.** Mix 8% of its text colour into
  the surface for the background and 23% for the border. The button fills
  on hover or press. Use `ghost` or `text` for nearby actions in a header.
  A secondary button has a soft neutral background.
- At rest a filled `variant="subtle"` field reads like text. Hover shows a
  light surface and a pencil. Focus shows the field frame. The type size
  never changes. See [subtle controls](primitives.md#controls) for touch and table cells.
  Reserve link styling for navigation.
- **The next step is one line.** An amber dot, a bold "Now", one
  sentence, one quiet text action with "→", and the due time at the end.
  No band, no box.
- **Money reads at a glance.** Amount columns are right-aligned tabular
  figures; the column that matters (payout, total) is 600, a negative
  amount keeps its minus sign in text ink (red only for a real problem,
  rule 7), and the sum row stands under one clear
  line without a ground.
- **Air between sections, density in rows.** Sections keep 16 to 20 px
  apart; the rows themselves stay compact.

Check: take a screenshot and squint. If grey blocks are the first thing
you see, a band is left; if coloured words fill a column, move the colour
to the sign.
