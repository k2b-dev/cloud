# The look

Every v2 screen follows this page. A screen that is clean but bare is not
done: grey text between lines, one weight for everything, no colour of its
app, nothing that shows the shape of its data. People reject such screens
as "wireframes". This page says what a screen must have instead, with
exact values, and how to check your own screen before you call it ready.

The values come from the approved design reference for v2 (direction
"self-assured": quiet lines, one clear hero, the app's colour where it
means something). Measures follow the v2 primitives and their tokens; a
port draws those values. Choose the right primitive, feed it real data
and leave nothing out.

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
Hero:        <the one figure or statement under the head> + <its real trend>
Eye path:    hero → <second> → <third>
390 px:      <what the phone shows, in order>
1024 px:     <what gives way: drawer, dropped columns, context below>
1440 px:     <the default layout>
1920 px:     <what the large screen adds: a context column, a two-column
             detail; never a wider list>
Identity:    owner colour <where>; data picture per row <which>
```

### 2. Start from the mockup, else from a recipe, never from parts

A new or rebuilt screen starts from its approved mockup and is ported 1:1
([mockups](mockups.md)). Without one, open the recipe that is closest to
your screen (see [recipes](recipes.md)), copy it, keep its composition and
replace the data.
A screen assembled from single parts reads as a random first draft even
when every part is right.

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

### 4. Fail your own screen

It is a wireframe, and not done, if any of these is true:

- it shows only grey text and lines, and the app's colour is nowhere;
- there is no hero, or there are two;
- every row has the same weight, and no column shows data over time where
  the data exists;
- a desktop table row wraps before using free width and dropping a secondary
  column (rule 4), or any row is one line on the phone;
- the open object has a plain white head without its sign and key facts;
- half the screen is empty while there is content to show;
- a count is the biggest text on the screen, or a heading;
- every row carries a chip, or OK states are coloured;
- the title repeats the open entry of the sidebar, or a fact appears twice;
- a 1920 px window shows the 1440 px layout stretched.

Check the list against the picture at each of the four widths, and name in
your report which rule each fix answers.

## The rules

### 1. One hero per screen

Right under the head stands the one figure or statement that matters
today, with its real trend beside it, and below them a line of
exceptions. It is the only figure of its size on the screen.

- Figure: 600 30px/34px, letter spacing −0.015em, in the app's ink colour.
- Under the figure: what it counts (500 14px/20px) and one meta line
  (12px/16px), such as "97 Personen · 23 neu in 7 Tagen".
- Beside it: its trend, 56 px high, as bars (3 px gap, radius 1.5 px) or an
  area. Today in the full app colour, earlier days in its soft tone, days
  without data in n200. Under the chart a caption line: start date, what
  it shows, "heute".
- Below, after a quiet line: the exceptions, each as "● number word ·
  who" (a state dot, the number bold, the word, the meta). Only real
  exceptions; never their own rows or cards.
- The hero has its primitive's padding, 20 px edge: `Band` 12 px above and
  below, `Figures` 16 px; 14 px between its rows and 32 px between figure
  and chart. On the phone figure, chart and exceptions stand one under the
  other.

Pick the figure from the brief: the count or amount a person acts on, not
the size of the table.

When empty or failed, the hero is only its number (or "–" when unknown)
and one short word, such as "offen" or "unbekannt". The sentence and the
one way out belong to `Empty` or `Failed` in the data's place; never repeat
the state's explanation in the hero or its meta line.

### Content links

Every value that points to something (a person, contract, place, document
or address) is a quiet underlined link: `Text href` keeps the text's ink
and draws the underline. Link the value, not its label; do not turn it blue
or give it a button frame. A value with no destination stays text.

When the whole entry opens, `Row` (`href` or `onOpen`) and `Table` (`open`)
underline its title for you. The line strengthens on hover and keyboard
focus, as it does on `Text href`. Completed tasks stay struck through.

Every overview number, in a hero or a strip of figures, leads to what it
counts with a quiet “›” after it. These limits apply to both rules:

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
omit it when all of the target is already shown here.

### 2. The app's colour says whose thing it is

The shell's tint (page background, rail) says where you are. The app's
own colour, the owner colour, marks what belongs to it: the hero figure
and its chart, the open row, the current tab's underline, the current
sidebar entry and the head of the open object. It is never decoration.

From the one app colour come four tones:

| Tone | Mix | Used for |
| --- | --- | --- |
| tint (`--k2-app-tint-mix`) | 7 % on the surface; 18 % in dark | object head, open row, current sidebar entry |
| tint 2 | 12 % on white | a stronger ground, such as a pressed control |
| soft | 32 % on white | earlier bars, OK ticks |
| ink (`--k2-app-text`) | host's readable ink, else 80 % with black; 55 % with white in dark | hero figure, current entry, open row's name |

Rows of another app on your page carry that app's colour, not yours.

A page about one thing with a colour of its own (a place's visitor page)
speaks in that colour: `Workspace accent={pageAccent(color)}` takes it from
data, and the same tones follow from it, readable by computation (see
`primitives.md`).

### 3. Every list shows the shape of its data

Exactly one column of a row carries data over time, where the data
exists: ticks, a spark or a stack of people. Never two pictures in one row,
never a picture as decoration.

- Ticks: bars 3 px wide, 12 px high, 1 px apart; a good beat in the app's
  soft tone, a failure 16 px high in red, no data 4 px high in n200.
- Spark: bars or a line in the soft tone, the last value in the full
  colour.
- People: `Avatar.Stack` of 20 px avatars overlapping by 5 px, "+n" as
  meta.

Red only for failure. A column of numbers stands right-aligned in tabular
figures (a `Table` column with `align: "end"`, a row's end, a total), so its
digits line up. Everything else keeps proportional figures: names, numbers
such as "K7M HGT 118", dates in a text column ("03.11.") and counts that
stand alone (in the sidebar, tabs, section heads, reactions). With Onest a
tabular "1" leaves a gap that reads as a space.

### 4. Rows keep one height

In a table a row normally is one line: `--k2-h-row` (40 px), or
`--k2-h-row-mark` (44 px) with the thing's mark. A list beside its open detail (a
queue, an inbox) shows two lines on the desktop: the name, then its meta
joined by "·". On the phone every mockup row is two lines, at least 56 px high.
Descriptions belong in the detail, not in the row.

Each line of a row has ONE shared text baseline, across its cells and its
end. Icons and marks centre on the text (its x-height or line centre),
never on a different font's box. Multi-line cells keep their own lines;
compare first lines, not a second line to a first.

A row uses at most two type styles, a style being font, size and weight
(a name in 500 and the rest in 400, or a 13 px line over a 12 px meta
line). Colour works inside them: quiet for what recedes (units, meta),
one state colour for what stands out. An accent is colour OR weight, never
both: "2 beschädigt" is red in 400, not red in 500. Keep units the same
size, only quiet. Numbers in a column (a table's end column, the time or
amount at a row's end) use tabular figures, which are not a new style. A
title, a sentence, a headline figure, a date in running text or in a text
column, and a count that stands alone use the font's own proportional
figures: a tabular "1" leaves a gap on both sides. Codes such as `B-05-1`
and `EP-2023` use the row's font and size, with proportional figures, also
in a table. Monospace is for reading or copying sign by sign, such as
a `Facts` value with `mono` and `copy`, not for another voice in a row.

An amount in a table defaults to a plain right-aligned number in the row
font, with tabular figures and its sign. If direction needs colour, use
colour OR weight, never both. `Chip amount="in"` or `"out"` normally marks
a single amount in a head or headline. One exception: an app with an
approved money-direction language may use amount chips in rows, as a badge
or as `variant="mark"` for the arrow in a circle and the number without a
badge ground. Both keep the row's type and weight, never larger, so colour
adds no third type style. The host sets `--k2-amount-in` and
`--k2-amount-out` as readable inks for each theme; the badge derives a 10%
tint. Without them, incoming is text on the surface and outgoing secondary
text on n100. The arrow names the direction in the inherited locale.
Mockups opt in with the [direction-language mark](mockups.md).

Codes and names stay whole: never `EP-20…`. For a long table name, use
free width first (`Table` column `rest`), then drop a secondary column,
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
then `--k2-t-meta`, 12px/16px), so a state in it is colour only. `Row`
has 8 px padding above and below, a 20 px name line (`--k2-t-row`), and a
52 px minimum for two lines (`--k2-h-row2`); its content and hairline can
make it taller. The starter keeps a 56 px minimum on the phone. List titles
follow the same rule: they wrap between words, two lines are the aim, a
longer title wraps and is never cut. `Row` does that with one and two
`lines`. A three-line row keeps its 72 px unless `wrapMiddle` lets a note
grow. A virtual row keeps its fixed slot. Both cut the title to one line (the full text still names the
row), so choose fewer lines or no virtualization where it must stay whole.

In multi-line rows an amount (`time`) and its action keep separate aligned
columns, beside the title on desktop and phone; neither stacks under the
other. Reserve their widths from the largest real values. `Row` does that:
a two-line row with a time or amount keeps its action in its own column
at every width, and three-line rows also reserve that column without a time,
so marks and text never overlap. One-line rows and two-line rows without
a time keep their deed under the text on the phone.

A row chosen for pairing uses `Row select={{ selected, mode: "tint" }}`:
`selected: true` gives the whole row `--k2-blue-tint`, with no checkbox and
no added border or box around it. It is a selection, distinct from `current`
(the open record in app tint) and `tick` (a completed task). With `onChange`
instead of `mode` the row shows its selection checkbox. Do not use `yours`
to imitate selection.

### Loading without real content

The server fills every initial table, list and record. No client-side first
load and no loading state on first paint; the island starts from that snapshot.
For later loads, choose from the request's purpose:

- A quiet refetch after one's own save, a timer or a live invalidation keeps
  the content visible. Do not cover it with placeholders.
- When the displayed result no longer matches the request (filter, source
  or page change, retry, explicitly requested reload, opening a detail), show
  placeholders in its exact shape: the same row count, row heights, columns,
  lead slots and reserved bands. Reserve that space before starting it;
  nothing moves on arrival. If the shape is unknown, name that gap instead
  of guessing a smaller skeleton.
- **Load more** keeps the loaded rows visible and appends placeholder rows
  after them. Existing rows keep their position and size.
- **Empty stays empty** while it loads again, including after a filter
  change or explicit reload. Keep the empty result; never guess row placeholders.

Retry above means data that never loaded. The retry of a failed refresh keeps
the content: [failed loads](data.md#failed-loads).

In a result area being replaced, draw the shape that will arrive, with no
visible real labels, numbers, buttons, "N of M · Load more", or group heads.
The app name, navigation and phone head may remain outside that data area;
the loading announcement is for assistive technology only. Keep the space
of bands and group heads that will arrive, as blank placeholders, so the
content below stays at the same position. Hidden real controls must also
leave the focus order and accessibility tree. The starter hides its held
content with `visibility: hidden`, `inert` and `aria-hidden`, and draws only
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
In Cloud, seed `query.create({ initial: { source, data }, ... })` or
`query.createInfinite({ initial: { source, pages }, ... })` from SSR
(`@k2b/stdlib/solid`). A matching source avoids a mount fetch; `refreshing()`
retains previous data, while `loading()` means no snapshot. `refreshing()`
also covers source changes and explicit `refresh()` calls: it is not a
placeholder decision. The screen tracks whether the request is quiet or
replaces the displayed result; the query has no UI-purpose accessor.
`loadingMore()` on infinite queries signals when to append placeholders
after `pages()`, not replace those pages. Preserve an empty snapshot as empty;
for infinite queries seed `initial.pages` with the empty first page, not `[]`
(zero pages trigger a first-page fetch). Queries do not reserve UI space or
predict row counts. Retained data is not fresh data for a different source.
Mark replacement loads `data-v2-load="later"` and rows, columns, leads and bands
as described in [mockups](mockups.md#2-build-a-mockup-that-ports). Compare
loaded/loading states in one run: `shoot.mjs` warns above 1 px of drift.
Load-more and empty-reload marks and checks are in the same mockup guide.

A `RecordHead wrap` in a head bar shows its full name at every width.
The head grows with the name, with the same height before and after
hydration. Break between words; break a token only when it cannot fit.

### 5. The open object has a tinted head

The object a person opened gets a head in the owner tint:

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
  facts and 12 px between wrapped rows, 16 px under the name. Beside a
  sign, the facts start 54 px in (40 px sign + 14 px gap). On the phone
  they start at the edge, two by two, with 12 px row and 16 px column
  gaps, 14 px under the name;
- a problem stands right there in red: its icon, one line in weight 500
  and a 12px/16px reason under it ("Liefert seit 10:40 keine Werte ·
  Zeitüberschreitung nach 15 s");
- its actions to the right of the name, 6 px apart. Use one tinted primary
  button, a quiet "…" for the other actions and the close ×.
  The primary floats on the phone (`Button floats`, `Workspace primary`).
  `Pane back` supplies the way back and the close × (`closes`) gives way.

### 6. Two line weights

The primitives draw two lines. Do not add your own.

- The clear line (`--k2-hairline`, n200) separates what must be told
  apart: a head from its content, a column head from the rows, a list from
  its detail, one section from the next, a frame.
- The quiet line (`--k2-hairline-subtle`, a step lighter than the clear
  line, where your version of `@k2b/ui` has it) separates every pair of rows of a list or table, including
  selected, current and tinted rows. Lists and tables, including grids, end
  without a line. No line separates a group heading from its first row.
- No lines between the columns of a table, and never two lines at one
  edge. When a table follows a head block, `StatusRow` or `FilterBar`
  directly, its column labels belong to that block: no line above them,
  one below.
  A phone list without column labels keeps the toolbar's closing line.
- A toolbar or status row in a row of its own under a head (a `Pane status`
  that is not a `StatusRow` or `FilterBar`, or a `Bar` first in the column)
  draws no line: the head's line parts the head, the rows and column heads
  after it draw theirs. Only a bar of tabs keeps the line under its tabs.
  `describeV2` reports such a line.
- Standalone tabs (`Pane head` tabs, `RecordHead tabs`) sit 9 px above the
  active tab's 2 px mark. In a head `Bar`, centre tabs and controls together,
  including the main action, a quiet `FilterBar` or the selection that takes
  its place. In both layouts the active mark sits on the line, name and
  count share one baseline, and a symbol centres on the words' line.
- A row of filters has as much room above its first control as at its start:
  a `FilterBar` in a row of its own (under a head's or tabs' line, or first in
  the pane) is the edge (20 px, 16 px on the phone) above, 6 px below; under
  tabs in a head's block the same. Two exceptions keep their row: a
  `FilterBar` that is its list's status row (`results`, `ListOrder` or a
  display at its end) stays 52 px with its controls on the middle (K1, and a
  selection takes its place without moving the list), and filters under a
  head without tabs stay close to it, one block (rule 9).
- A `Notice` that stands first under a pane's head meets the head: its tint is
  the edge, and the head draws no line above it.
- Air carries the same hierarchy, measured **text edge to text edge**:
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
- Keep a list's group heads **43 px high**, the normal one-line `ListGroup`
  box (16 + 20 + 6 + 1 px). A small `Table` and its phone form draw their
  group heads the same way; the large table (`select`, `sticky`) keeps its
  36 px group row on the surface and a virtual table its fixed 36 px head. Place the text within that fixed box to meet
  the ratios; taller rows may need more space before the box. Its title
  uses row type in 600, its count quiet beside it. An action is a quiet
  text link on the same baseline; no button or hint line inside the head.
  `ListGroup action` and `TableGroup.action` put one quiet text action after
  the name and count on the same baseline; its small size comes from the
  place. `ListGroup` has no fixed-height prop and makes the first head
  38 px; name that height gap. Sections follow rule 9.
  The first row under a head has no line.
- A **detail sub-head**, inside a detail column's section, has 16 px above
  and 4 px below. It is not another section head or a hint inside one.

### 7. Colour only for problems

An OK state on its own is normal: a small grey dot and the plain word in normal ink, without a
ground ("● Liefert"). A warning is an amber dot with its word in amber,
in the row's weight; a failure a red dot with its word in red, also in the
row's weight. Colour and mark carry the state; a paused or empty
state a grey dot with a muted word. No green chips, no tinted pills for
OK, no chip in every row.

### 8. Five type steps

| Step | Value | For |
| --- | --- | --- |
| meta | 400 12px/16px | labels, counts, times, captions |
| row | 400 13px/20px | rows and most text |
| body | 400 14px/20px | reading text, section heads (600) |
| lead | 600 18px/24px | the open object's name, a phone title |
| figure | 600 30px/34px | the hero figure, once per screen |

Numbers in a column use tabular figures; a figure that stands alone does not.
A count is meta text, never a heading.

### 9. Dense, not busy

- Head 56 px; a toolbar under it `--k2-h-bar` (40 px); a table's column head 36 px
  (`--k2-h-columns`) on the surface, quiet meta words over one clear line.
- Detail `Section`: no outer top padding, 8 px below; its head has a
  `--k2-h-status` minimum (52 px), 8 px top inset and no bottom inset,
  centred body type in 600. A long title grows the head. In `Pane side`,
  the section has 12 px above and 4 px below, a `--k2-h-control-small`
  head (28 px) with no vertical inset and row type in 600. Facts as a
  grid with a 116 px label column (104 px on the phone), 8 px between
  rows, 16 px between label and value; feed entries 7 px above and below.
- Section heads have the size of their column: main is 14/600 with a 52 px
  minimum and 8 px top inset; context is 13/600 with a 28 px minimum,
  no head inset and 12/4 section padding. The starter follows these
  primitive values. Long titles grow the heads; the fixed 43 px rule above
  is for list group heads.
- Text edge 20 px, 16 px on the phone.
- More information per screen than a classic admin page, but each fact
  once.

### 10. Settings are rows, not a form letter

A setting is its label and a one-line hint on the left and its value at a
fixed width on the right (`Setting`), with its current state visible at a
glance. Sections are split by a clear line. Never full-width fields
stacked one under the other.

### 11. The phone is dense too

- The menu button, the location and the page's views share ONE 44 px head
  (`--k2-h-tabs`), never two stacked bars. In the starter: menu → "Anfragen"
  → "Offen / Erledigt", with search at the end. The location is short;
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
- Tables become two-line rows of 56 px with their mark.
- The hero stands as figure, chart, exceptions; the object head keeps its
  tint, its facts follow rule 5.
- An open object is the page, with its way back.

Between 1024 and 1280 px, while navigation is a drawer or collapsed, creating
stays reachable in the existing head row, without a second toolbar:
`Workspace primary` stands as an icon button right after the drawer's
button there, as in the sidebar's name row. Draw it so in a mockup.

### Long navigation

`Nav` owns scrolling its groups between the title and foot; do not add a
second scroller. Fold rarely used entries inside each group with a
`NavItem`'s `items` (no `icon` or link on the fold). Keep every entry name
unique across the nav, including folded entries; use contextual fold
names such as "Weitere Teams". A group has only its label: no description
under it, no visible action word. Use `action: { label, icon, href }`
(or `{ label, items }` for its "…"): an icon button whose label is its
accessible name and tooltip.

One short hint line under a **nav entry** is allowed where its domain
needs it, such as "Dokumente, die wir schreiben"; never a description
paragraph. In the mockup it is a quiet 12px/16px second line of that entry.
Port with `NavItem hint`, also on a folding entry. Group-level description
lines and worded group actions stay forbidden.

A fold starts open while one of its descendants is current, at any depth,
or with `open` on the folding `NavItem`, including in server markup. Show that in a mockup with the active child
visible and `aria-expanded="true"`. A person can close it; that choice lasts
through model refreshes until navigation makes another descendant current.
Unrelated folds keep their visit state, with no persisted state between
visits. The requested scroll-end fade remains a gap in this version: the
nav groups scroll, but only pane content has the vertical fade.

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
A meta with `href` is a link with the link underline.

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
gets a context column (`Pane side`) beside it on a large screen. Never a
wider list, never an empty half.

### 13. Calm surfaces: light lines, no grey bands

The surface is white and calm; structure comes from type, one clear line
and air, not from grey grounds. A screen that stacks grey bands (a grey
column head, a grey hint row, boxed figure tiles) reads as an old admin
page even when every value is right.

- **No grey bands.** Column heads, group heads, a "next step" line and a
  strip of stage counts stand on the surface. A column head is quiet meta
  words (500 12px/16px, subtle) over the clear line; a group head keeps its
  own type. Grey ground is only for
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
- **Editable values look like values.** A category or owner that can be
  changed in place is the plain value with a quiet selector sign; hover
  gives it a ground. Underlines belong to references (content links),
  not to pickers.
- **A strip of stages, not boxes.** Pipeline counts stand in one row of
  equal columns without frames or dividers: the state's sign and name, the
  number (600 22px/26px, the one size outside the type steps, only here)
  with one meta beside it, and a 2 px line under
  each column. The active filter colours its line in the state's colour; a
  stage at zero turns subtle.
- **The next step is one line.** An amber dot, a bold "Now"/"Jetzt", one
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

## Two reference screens, in words

**A list of sign-in clients.** The head holds the views and "Neuer
Client". Under it the hero: "178 aktive Verbindungen", "97 Personen · 23
neu in 7 Tagen", beside it 30 days of new connections as bars, today in
the app colour; below, two exceptions: "2 selbst registriert · Terminal
neu seit Mo." and "● 1 ungenutzt seit 30 Tagen · Testzugang". The table
shows each client with its letter mark, its kind as a quiet badge, who may
use it, a stack of the people connected, the count and the last use. The
open client, Belegablage, has its row in the tint and a tinted head: its
sign, "Belegablage", "Belege der Buchhaltung · vertraulich" and three
facts: "Verbunden 6 von 6", "Zuletzt vor 1 Std", "Angelegt vor 2 Monaten". On
a large screen the detail shows people per day, access and technical facts
on the left, the connected people and the history on the right.

**A list of metric sources.** The hero: "Werte heute" with the day's
count, "seit 00:00 · 6.612 Serien", beside it the values per hour;
exceptions: "● 6 liefern Daten", "● 1 Fehler · Drucker Halle 2 seit
10:40", "● 2 ruhen · 1 pausiert · 1 neu". Each row: the source's mark, its
state as dot and word, 30 minutes of fetches as ticks (one red tick where a
fetch failed), the values today, the last fetch. The open source has its
problem in its tinted head: "Liefert seit 10:40 keine Werte ·
Zeitüberschreitung nach 15 s, 3 Abrufe in Folge · Alarm an Felix Thal und
Lena Hartwig", and its latest fetches as a short table with times in
the row font.

## When a part is missing

The hero band and the tinted object head come from `@k2b/ui` parts. Where
your version does not have them yet, build everything else of the page,
put the hero's figure and trend in a `Cells` cell with `trend`, and write
the gap at its place, so it is found and replaced:

```tsx
// k2b-ui gap: hero band (look.md rule 1)
// k2b-ui gap: tinted object head (look.md rule 5)
```

A gap is named in the report; it is never a reason to ship the screen
bare.
