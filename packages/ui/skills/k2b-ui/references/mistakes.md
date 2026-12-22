# Mistakes, what reports them, and the fix

Each entry: the message (shortened), why it is wrong, the fix. Agents trained
on Tailwind make the first group most; the second group comes from building
without a recipe.

## Layout written by the app

### `class on <div> in a v2 screen` (rule `v2-app-layout-css`)

The same for `style`, `classList`, `className`, `{...spread}` on a plain
element, a `ref` that sets styles, `<style>`, and `import "./x.css"`.
v2 primitives own spacing and type; a class is a second way to lay out.

```tsx
// wrong
<div class="flex gap-2 p-4"><Chip status="ok">Aktiv</Chip><Chip tag>Neu</Chip></div>
// right: in a column or bar
<Inline><Chip status="ok">Aktiv</Chip><Chip tag>Neu</Chip></Inline>
```

Padding around a notice, a list or a toolbar is never needed: every band
already carries the text edge and reaches both column edges.

A screen ported from its mockup (MOCKUP-PORT) is the exception, by name:
its own markup lives in a `Canvas`, and a component of it that draws the
mockup's markup beside v2 controls is a file `*.port.tsx` (an island of one
`*.port.island.tsx`), next to its `*.port.css`. There its own elements
carry `class` and `classList`; it writes no `style` and puts no class on a
v2 part, and the root of each component it exports carries `data-port`.
Its screen places every use of it inside a `<Canvas>`; a port may place
another port without one, as its child, in a slot or in its own file, so
the chain starts at a Canvas (`<ItemRow> comes from the port
ItemRow.port.tsx and stands outside a Canvas` names the break). A
component that returns a port is placed where it is used, such as a
visitor page in Cloud's reception frame.

### `innerHTML on <div> … use Prose`

Markup brings its own classes. Reading text goes into
`<Prose markdown={…} />`, which renders safe Markdown.

### `<Canvas> stands as the root of a component` / `outside a v2 primitive`

`Canvas` takes its size from the primitive around it. Return the drawing
from your component and place it: `<Band><Canvas label="Karte"><Map
/></Canvas></Band>`.

### `… restyles the v2 class .k2-row` (rule, in an app stylesheet)

App CSS may not target `k2-` classes, `data-k2-` attributes or set `--k2-`
tokens. If a primitive looks wrong, report it as a gap of `@k2b/ui`.

### `--k2-text is a @k2b/ui v2 token; only … a ported screen's *.port.css read it` (rule `css`)

An app's `app.css` reads no v2 token. A screen ported from its mockup
keeps its own CSS in `<screen>.port.css` (beside the screen, or under
`styles/` and imported by `app.css`) and maps the mockup's values to the
v2 tokens there: `color: var(--k2-text)`, `padding: 0 var(--k2-edge)`.
The rule checks that every v2 token it names exists. Setting a `--k2-`
token or targeting a `k2-` class stays forbidden there too.

## Structure

### `plain <div> in Pane "…": no primitive owns it` (outline)

Rule 3, fixed places. A wrapper element in a `Pane`, `List`, `Section`,
`Group`, `Band` or `Workspace` has no edge, no line and no type role.

```tsx
// wrong
<Pane><div><h2>Kontakt</h2><p>+49 30 5550 142</p></div></Pane>
// right
<Pane>
  <Section title="Kontakt">
    <Facts items={[{ label: "Telefon", value: "+49 30 5550 142" }]} />
  </Section>
</Pane>
```

### `app wrapper without box: div… breaks a v2 spacing selector` (layout and browser outline)

A plain wrapper between v2 parts stops the library’s child and sibling
spacing rules. Even `display: contents` on an app wrapper does not make
selectors see through it. Remove it, or use the v2 part for the group.

```tsx
// wrong: the div interrupts the Section’s rules for its rows
<Section title="Contacts"><Row lines={["First"]} /><div><Row lines={["Second"]} /></div></Section>
// right
<Section title="Contacts"><Row lines={["First"]} /><Row lines={["Second"]} /></Section>
```

`measureV2Layout` and `describeV2Page` name the wrapper and affected parts
using the spacing selectors in the loaded v2 stylesheet. A wrapper with
its own border, background, padding or layout is outside this finding;
that does not exempt it from the app layout rule. SSR island elements are
transparent to the shipped selectors and need no replacement.

### `loose text "…" in Pane` (outline)

Text needs a type role: `<Text>`, `<Text type="body" weight="strong">`, or a
`Notice` when it is a message.

### `Button "…" stands alone in Pane and takes its full width` (outline)

A button has a place: `Bar end` (a head or a footer bar of a form), `Row
action`, `Section actions`, `Group actions`, `Notice actions`, `Tiles
more`. A form's buttons go in its pane's `foot`.

### `Group "…" stands in another Group` (outline)

Groups are never nested. Use one `Section` with several `Group`s; inside a
group use `Text`, `Table`, `Facts`, `Row`.

### `2 primary buttons (…)` (outline)

Keep one primary action on the page and one in each open dialog or sheet.
The message names the affected dialog. The primary uses a light tint at rest.
Use the neutral default for other buttons and `ghost` or `text` in headers
and at row ends.

### `the primary action is hidden at this width` (outline at 390 px)

Give `Workspace` the head's main action as `primary`; it floats on the
phone, and mark the head's button `floats` so it leaves the head there.
Every other head control stays on the phone (`keep` is deprecated). An open detail on the phone is a page of its own: the
list's main action does not float over it, and the check says nothing there.

### `2 primary buttons ("Neu", "Neu")` (outline at 390 px)

The head's main action and the floating `Workspace primary` both show. Mark
the head's button `floats`: on the phone it leaves the head, and a head that
then holds nothing but its path and search gives way.

### `the floating main action … covers "Speichern" at this width` (outline at 390 px)

On the phone `Workspace primary` floats at the bottom right. A form at the
end of a pane slides under it. Put the form's buttons in its pane's `foot`
and mark it `footFixed`: the floating main action gives way to it. A form or dialog is its own route
on the phone; beside a list it is a `Pane detail`, which leaves at that width.

### `Table "…" is 312 px wider than its column at this width` (outline at 390 px)

The widths of the columns that stay do not fit the phone, so the last
columns (often the amount and the deed) are cut off. Give the table
`phone(row)`; `drop` alone is rarely enough. The same happens at 1440 px
when a `Pane detail` beside the table has no `width`.

### `Failed "…" stands in a bar` (outline)

`Failed` belongs only where data that never loaded would
stand. In a status row or bar, a connection that retries on its own says so
in words (`StatusRow lead` or a fact) without a button; something a person
must fix is a `Notice` that names the deed.

### A line under a section head, between entries, inside a group

Rule 9. You drew it with your own element or a `Bar` between entries.
`Section`, `Group` and `List` draw the lines they need; remove yours. A
`Bar` belongs at the top (head, status) or as a form footer.

## Measured layout (`measureV2Layout`)

- `line … stops 20 px short of the left … edge of its column`: something
  pads a band. Remove the wrapper; the band must stand directly in the
  `Pane`.
- `double line: … and … at … px`: two parts draw a line at the same place,
  usually a `Bar` right under a `Bar`, or a `Band` before a `Section` end.
  Drop one of them.
- `line inside …: … separates parts of one thing`: a line between the
  parts of one band or group, at any distance (rule 9). Remove the element
  that draws it; spacing alone separates the parts.
- `control … cuts its label`: a button, chip or tab without the room for
  its whole label. Shorten the label, give the place more room (a `width`
  on the pane), or move the action where it has room.
- `… wraps to 2 lines; it stays on one line and ends with "…"`: a line of
  a three-line row or a cell of a table with widths wraps. Report it as a
  primitive gap; the primitive owns the cut.
- `text outside the type roles: 15px/22px 500`: own font sizes. Use
  `Text type`; emphasis is `weight`, never a size.
- `grip …: pill centre … px off its line`: a primitive bug. Report it.

## Types

- `Property 'label' is missing` on `Button`: an icon button needs a name.
- `Type '"red"' is not assignable to type 'Status'`: tones are meanings
  (`ok`, `warn`, `bad`), not colours.
- `Property 'class' does not exist`: no part takes classes; pick the part
  that owns the look.
- `Object literal may only specify known properties` on `Chip`: one chip is
  one kind (`status` or `tag` or `amount` …).

## Habits that pass the checks and still look wrong

- A grey band of your own behind a column head, a hint line or a row of
  stage tiles, or framed tiles with dividers for counts: heads stand on the
  surface, counts stand in a frameless strip, a hint is one line
  ([calm surfaces](look.md#13-calm-surfaces-light-lines-no-grey-bands)).
- A state written in green or blue in every row of a column: grey words,
  the colour on the sign.

- A `Text type="lead"` as a page title inside a pane: the title belongs in
  the head `Bar start`, the lead statement in `StatusRow lead`.
- Building a list from `Band`s: many like things are a `List` of `Row`s
  or a `Table`.
- A "Retry" button of your own after an error: data that failed to load
  once is `Failed` in its place; a connection that retries on its own says
  so in the `StatusRow` without a button; something a person must fix is a
  `Notice tone="bad"` whose action names the deed.
- An empty list as a `Band` with muted text, or nothing at all: use `Empty`
  (or `Table empty`) with one sentence and one way out.
- A spinner or a blank pane while data loads: use `Loading` (or `Table
  loading`) with as many rows as usually come, so nothing moves.
- An open entry kept only in state: the detail is lost on reload. Put it
  in the address, give `Pane detail` a `back` with `href`, open rows by
  `href` and `onNavigate`.
- Colour without a word: a red dot alone says nothing; `Chip status="bad"`
  carries the word.
- `marks` on a two-line `Row`: they add a third line. Use `end` or three
  lines.
- A segmented control (or a row of pressed buttons or chips) that switches
  views or panels: that is `Tabs`. A segmented control only chooses a
  value, such as a state or a width.
- Own `URLSearchParams`, filter state beside the address, a row of filter
  `Chip`s or a filter `Popover`: declare the list with `defineListQuery`
  and show it with `FilterBar` and `ListOrder` (`filtered-table.tsx`).
- `side` on an outer `Pane detail` (a list beside an open record): the
  detail becomes the list's context column and moves under the list. Put
  `side` on the inner column only, the info column inside the detail.

## Ports that drift from their mockup

- A port "tidied up" on the way (another gap, a quieter colour, a line
  left out, a part swapped for a primitive with other numbers): the
  approved mockup is the specification. Put the mockup's value back, or
  change the mockup first and get it approved.
- Behaviour drawn by hand inside the `Canvas` (a menu of `<div>`s, own
  focus handling, a hand-made dialog): use the primitive in that place;
  only its look comes from the mockup.
- A port's CSS that names a `k2-` class or sets a `--k2-` token: it
  restyles the library for every screen. Read the tokens; for a part that
  looks wrong, name the gap.
- A side-by-side at one width only, or a fixture with less than the
  mockup shows (a list where it has a table, four rows where it has
  twelve): the comparison proves nothing. Every width, the mockup's data.
