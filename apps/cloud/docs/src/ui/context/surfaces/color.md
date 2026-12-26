# Colors and selection

These are the color style guidelines for `@k2b/ui` and for the apps that use
it. They say when color carries meaning, which states use the selection color
(in a Cloud app, the app color), what stays platform blue, and what stays
neutral.

The look stays clean and flat. Type, space, and order make the hierarchy.
Color goes only where it means something.

## Use color with meaning

- **Color comes from content.** Tags, status, places, and stock carry color.
  A Kanban card may take the color of its tag.
- **Color is never the only signal.** A name, an icon, a count, or an
  underline always goes with it.
- **Surfaces stay neutral.** Menus, popovers, dialogs, sheets, the chat
  composer, the model card, and cards without meaning get no tinted
  background.
- **One selection rule.** On a white surface a selection is tinted. On a
  colored surface it is white. Only the one main action of a view is fully
  filled, so two accent fills never sit side by side.
- **No fake depth.** No paper, stone, grooves, or decorative shadows. A
  shadow appears only between layers, from the shared tokens: an island in the
  main content casts a soft one, and everything else is flat
  ([Layers and shadows](/en/ui/surfaces/elevation)).

## No accent stripe

A box is never set off by a colored line of 2 px or more at its start. A
thick colored edge on a tinted box reads as decoration and competes with real
status color.

- **Set a box off by its tint, a dot, or a symbol.** A marked line takes a
  quiet fill, a note or a diagnosis a neutral tint, and a status a dot or an
  icon beside its words.
- **A quote keeps its rule.** A quote is the one box with a rule at its
  start: thin, neutral, and exactly 2 px, the same in Markdown, editors, and
  apps.
- **Focus stays visible without a stripe.** A writing field that opens in
  place colors its existing 1 px line with the focus color, at the same width,
  so no text moves.

`bun scripts/check.ts accent-stripes` (UI-31) finds start borders and inset
stripes of 2 px or more in CSS, `@apply`, and class lists. A real exception,
such as a text cursor or a marker on a time line, names its reason in a
comment: `accent-stripes: allow <reason>`.

## Contrast

Text uses strong contrast: darker secondary text, stronger level steps,
slightly larger secondary sizes, and tighter titles. The exact roles, sizes,
and contrast floors are in [Ink hierarchy](/en/ui/surfaces/utilities#ink-hierarchy).

Keep the current container and its destinations easy to distinguish from
other selectable containers: use strong ink for the current container and
the readable muted text tone for the others' names and icons. Preserve status
colors and active destination fills. Do not fade an entire navigation subtree
or make another container look disabled. [Navigation's optional context
marker](/en/ui/layout/navigation#container-context) expresses this without
changing callers that omit it.

Content weight also carries meaning. In a mail list, read senders and subjects
use regular weight; unread rows add semibold type and the unread marker.
Selection keeps its fill independently of unread emphasis.

## Field edge

Everything a person fills in or chooses shares one thin edge: text fields,
number fields, selects, comboboxes, tag and date fields, colour fields, input
buttons, the Markdown editor, the signature pad, choice cards, filter chips,
and subtle buttons. The field is white, and its edge is always
`--k2b-edge-width` (1 px) wide, drawn inside the box as one border. A second
source inside it, such as an inset shadow, leaves a lighter seam at
fractional zoom. Parts inside the field, such as number steppers, fill up to
that border and part from the value with one 1 px line in `--k2b-edge`.

Focus and errors add a soft ring outside the edge:
`0 0 0 var(--k2b-edge-ring-width)` (3 px) in `--k2b-edge-ring-share` (18 %,
24 % in the dark theme) of the edge colour. The ring is a state mark, not
depth: a flat band without blur that never takes room, so the box and the text
never move:

| State | Edge | Ring | Fill |
| --- | --- | --- | --- |
| Rest | `--k2b-edge` (light grey, the strong border) | none | `--k2b-surface` |
| Hover | `--k2b-edge-hover`, one step darker | none | `--k2b-edge-hover-bg`, slightly darker |
| Focus | `--k2b-edge-focus` (strong blue) | blue | `--k2b-surface` |
| Error | `--k2b-edge-danger` | red | unchanged |
| Error with focus | `--k2b-edge-focus`; the error message stays | blue | unchanged |
| Disabled | `--k2b-edge-disabled` (light) | none | `--k2b-surface-muted` |

A control with its own edge reads `--k2b-edge-color`, the colour of the
current state, and draws the ring from `--k2b-edge-ring`. It rests with
`--k2b-edge-ring: transparent`, and a state sets
`--k2b-edge-ring: color-mix(in srgb, var(--k2b-edge-color) var(--k2b-edge-ring-share), transparent)`,
so the ring follows the edge colour in every primary scope. No control casts a
depth shadow (see [Elevation](/en/ui/surfaces/elevation)). In forced-colors
mode the border takes the system colour and focus adds the system outline.

Large writing surfaces with their own frame are not fields and keep a 2 px
frame (`--k2b-frame-width`): the assistant prompt of `Chat.Composer`, which
takes the AI colour with a soft glow outside (`--k2b-ai-glow`) on focus, a
mail draft in the reader, and a toned dialog frame. Editor surfaces such as
the Notebooks and CodeMirror composers keep their own frames too. Do not
extend the glow or the frame width to other controls. The `field-edges` rule
rejects a 2 px line in a field-edge colour and any width token set outside
`@k2b/ui`.

### Filters, buttons, and clickable cards

Controls next to fields follow the same rule: the box never changes, and only
the chosen value of a segmented control casts a shadow
([Layers and shadows](/en/ui/surfaces/elevation#island-or-flat)).

| Control | Edge | Hover | Active | Focus |
| --- | --- | --- | --- | --- |
| `FilterChip`, `FilterToggle` | the field edge, as a 1 px inset | `--k2b-edge-hover` edge, `--k2b-edge-hover-bg` | selected edge and fill in the app ink | `--k2b-edge-focus` edge and ring |
| `SegmentedControl` option | none; options sit on the track `--k2-seg-track` | light tint `--k2-seg-hover` | raised on the track in `--k2-seg-chosen`, text in `--k2-seg-chosen-ink`, the same in every app | 2 px blue ring `--k2-seg-focus` |
| `Tabs` tab, `ViewTabs` view | none | light tint | selected fill in the app ink, no edge | `--k2b-edge-focus` edge, the band inside (the strip clips) |
| Secondary `Button` | Neutral fill and matching edge | Darker neutral fill in light mode, lighter in dark mode | | focus ring with a gap |
| Subtle `Button` | 1 px `--k2b-edge` (the field edge) | `--k2b-edge-hover` edge, `--k2b-edge-hover-bg` | | focus ring with a gap |
| Interactive `Paper` | 1 px `--k2b-border-strong`, never darker | `--k2b-edge-hover-bg` | | focus ring |

A chosen control (an active chip, a chosen card or tile) already carries the strong edge, so focus on it takes the shared focus
ring with a gap instead of the soft ring.

A drop place (`Dropzone`) has a thin dashed edge in `--k2b-edge-hover`.

Check boxes and radio marks have a 1.5 px mid-grey edge
(`--k2b-edge-mark-width`, `--k2b-edge-mark`) of at least 3:1, so an open box
reads as a control.

The selected edge mixes `--k2b-edge-selected-share` (all of it) of the app
ink into the surface; the fill mixes `--k2b-edge-selected-fill`, and on hover
`--k2b-edge-selected-hover-fill`. All of them are white on a tinted section
group as well.

## Selection color

Selection marks where the person is or what they picked. Three optional host
hooks carry it:

- `--k2b-app-workspace-selected` fills selected navigation. It defaults to
  `var(--k2b-selected)`.
- `--k2b-app-workspace-active` is the ink on that fill, and the selection
  controls below mix their selected edge and fill from it. It defaults to
  `var(--k2b-action)`.
- `--k2b-row-selected` fills selected list rows and files. It defaults to
  `var(--k2b-selected)`. A selected `DataTable` row mixes 16 % of
  `--k2b-app-workspace-active` into the surface instead, so it still reads
  between the table's lines.

Without a host value, selection keeps the platform selection color. A host
sets the hooks on its own scope to give selection its color. Cloud maps them
to the active app's color, so in a Cloud app the selected row, the selected
navigation row, and the selected view carry the app color, not gray and not
platform blue.

Selection changes the fill and the ink. Padding and border width stay the
same, so nothing moves when a row or option is selected. Only a selected
sidebar row also turns semibold; its label reserves that width in advance.

### Navigation fill

| State | Primitive | Class |
| --- | --- | --- |
| Selected sidebar row, object chip, or sidebar icon action | `AppWorkspace.SidebarItem` | `k2b-app-workspace` |
| Selected navigation row | `Navigation` | `k2b-navigation` |
| Open page in a touch app's sidebar, and the one that is loading | `MobileShell.Sidebar` | `k2b-mobile-shell` |

### Selected tabs and filters

An active filter is a selection state and carries the app ink like the
selected navigation row. It draws it as the 1 px selected edge with a light
fill instead of the navigation fill, so it reads as a control (see
[Filters, buttons, and clickable cards](#filters-buttons-and-clickable-cards)).

| State | Primitive | Class |
| --- | --- | --- |
| Active filter | `FilterChip`, `FilterToggle` | `k2b-filter-chip` |
| Selected choice in a menu's tiles | `Dropdown` | `k2b-dropdown` |

A selected tab (`Tabs`), the current view (`ViewTabs`), and the active tab of a
pane group (`Panes`) show the choice with the same light fill and app ink
only, without an edge.

A [segmented control](/en/ui/actions/segmented-control) does not take the app
ink. Its chosen value is raised on the track and looks the same in every app,
also in a menu's row of choices.

Do not draw a chosen view, range, or filter as a filled primary button such
as `variant={chosen ? "primary" : "secondary"}`. That makes a choice look like
the main action.

### Row fill

| State | Primitive | Class |
| --- | --- | --- |
| Selected file tile or list row | `FileGrid` | `k2b-file-grid` |
| Selected file tree row | `FileTree` | `k2b-content-file-tree` |
| Activity row for the open object | `Digest.Event` from `@k2b/ui/v2` | `selected` |

A selected table row (`DataTable`) is a stronger fill of the same app ink and
never a coloured line or bar; see [Tables](/en/ui/content/tables#presentation).

## Controls stay platform blue

Controls say what a person can do or what a field holds, not where they are.
They keep the platform colors `--k2b-action`, `--k2b-action-solid`, and
`--k2b-selected` by default. The selection hooks never change these controls:
buttons, inputs, checkboxes, radios, switches, and every focus ring
(`--k2b-focus-ring`), plus keyboard-active options, pressed toolbar buttons,
and checked cards.

| State | Primitive | Class |
| --- | --- | --- |
| Primary button, the one main action | `Button` | `k2b-button` |
| Checked checkbox | `Checkbox` | `k2b-check` |
| Switch that is on | `Switch` | `k2b-switch` |
| Checked card | `CheckboxCard` | `k2b-checkbox-card` |
| Keyboard-active or selected option | `Select`, `Combobox`, `MultiSelectInput` | `k2b-choice-option` |
| Checked choice chip in a field or picker filter | `ChoiceChips`, `Select` | `k2b-choice-groups` |
| Chosen card or compact framed row | `ChoiceList` | `k2b-choice-list` |
| Chosen icon of a few | `IconChoices` | `k2b-icon-choices` |
| Keyboard-active suggestion | `AutocompleteEditor` | `k2b-autocomplete` |
| Current page | `Pagination` | `k2b-pagination` |
| Chosen page of a PDF | `PdfThumbnails` | `k2b-pdf-thumbnails` |
| Selected date, month, or duration | `DatePicker` | `k2b-date-grid`, `k2b-date-months`, `k2b-date-durations` |
| Selected range | `RangePicker` | `k2b-range-picker` |
| Selected period preset | `PeriodPicker` | `k2b-period-picker` |
| Selected tone or emoji group | `EmojiPicker` | `k2b-emoji-picker` |
| Pressed toolbar button | `Toolbar` | `k2b-toolbar` |
| Selected table size | `TableSizePicker` | `k2b-ste-size-row` |
| Enabled table header | `TextEditor` | `k2b-ste-header-choice` |

In `MarkdownEditor`, only the pressed tool's lettering or icon turns blue.
The toolbar stays transparent. In forced colors, a line marks the pressed tool.

Choice cards (`ChoiceList` and `CheckboxCard`) are cards on the field edge:
a 1 px grey edge at rest, the `--k2b-edge-hover` edge and
`--k2b-edge-hover-bg` on hover, and a strong blue `--k2b-edge-focus` edge with
the focus ring on focus; a chosen card shows the shared focus ring with a gap. A chosen or checked card draws a
second line inside its edge, 2 px in all (`--k2b-edge-selected-width`), in
`--k2b-action` over `--k2b-edge-selected-fill` (`--k2b-edge-selected-hover-fill`
on hover), in platform blue like the radio or checkbox inside it. An invalid
checkbox card has the `--k2b-edge-danger` edge and the red ring; a disabled
card has the light `--k2b-edge-disabled` edge on `--k2b-surface-muted`. The
second line lies inside, so no card or text moves.

`ChoiceList variant="list"` joins rows inside one fine neutral frame. A chosen
row uses `--k2b-selected` and a semibold label; focus is an inset
`--k2b-edge-focus` ring. The radio keeps the platform action ink.

`TextEditor` and `TableSizePicker` use the optional `@k2b/ui/text-editor`
entry point. The header switch is a checked menu control; it is not a drop
target.

An application's main action may deliberately use its app accent through
`--k2b-action-solid` and `--k2b-action-solid-hover`, scoped to that action.
Mail's approved Compose and Send actions use this exception. In this repository,
each exception has an exact entry in `scripts/checks/selection-tokens.ts`.
Other controls, focus rings, status colors, and tag colors retain their roles;
this does not change navigation or content-row selection tokens.

### Drop targets

Drop targets and other control states keep the platform fill.

| State | Primitive | Class |
| --- | --- | --- |
| File over a dropzone | `FileDropzone` | `k2b-dropzone` |
| Item over a drop target | `DropTarget` | `k2b-drop-target` |
| Item over a tile of a drop overlay | `DropOverlay` | `k2b-drop-overlay` |
| Files over a page or region | `FileDropTarget` | `k2b-file-drop` |
| Item over a folder | `FileTree` | `k2b-content-file-tree` |
| Event over a day while it moves | `Calendar` | `k2b-calendar-month` |
| All-day entry over a day of the day view while it moves | `Calendar` | `k2b-calendar-days` |

`SortableList` uses the same platform blue without a fill on the rows: the
line where a moved row lands is `--k2b-action-solid`, and the head of the
column it would land in takes the platform fill.

### Links

Link text in content stays body ink. Its underline, and the arrow of a web
link, use `--k2b-link-accent`, which defaults to `var(--k2b-action)`. It is a
separate host hook; the selection hooks do not change it. Cloud maps it to the
app ink, as described in [Markdown](/en/ui/content/markdown#links-and-references).

## Status stays green, yellow, and red

Status uses the shared intent tones `info`, `success`, `warning`, and
`danger`. Status color never marks an app, and an app color never marks a
status. A red app must not make normal navigation look destructive. See
[Badges](/en/ui/feedback/badges).

## Icon tiles

App, file-type, and model icons sit in a soft chip of their color:
`k2b-icon-tile` takes its fill from the glyph color. Status icons and avatars
do not use it. Folder icons and the icons of object rows, overview headers, and
panel dialogs take the selection ink `--k2b-app-workspace-active`, so in a
Cloud app they carry the app color. Sizes, fill shares, and states are in
[Icon tile](/en/ui/surfaces/utilities#icon-tile).

## One color per person

A person has one color wherever they appear: the tint behind their avatar
initials, their cursor in a shared text, and the passages they comment on.
`personColor(name)` returns it from the display name, and `Avatar` uses the
same palette (`PERSON_COLORS`), so build person colors from it instead of a
second palette. The palette has no plum, which means AI, and no yellow, which
reads as a text highlight. Two people can share a color, so the name always
appears next to it.

The eleven hues are dark enough for white initials (at least 4.5:1) and stay
apart for people with a color-vision deficiency. On the dark surface each hue
has a lighter step (`PERSON_COLORS_DARK`, `personColorDark(name)`). A mark
drawn on the page in a person's color, such as a comment bar, a commented
passage, a dot or a presence swatch, takes `personMarkColor(name)`: a
`light-dark()` of both hues, so it keeps 3:1 against the surface in either
theme. Where a contract stores the hex, `personMarkColorOf(hex)` turns a hue of
the palette into that pair and leaves any other color as it is. Use the mark
color in CSS only; a fill behind white text, such as initials or a caret's
label, keeps `personColor`.

Other stored data colors, such as a tag, a status or a priority, follow the
same rule for marks. `markColorOf(hex)` returns a `light-dark()` pair. Its
light side keeps 4.5:1 against the light surface, and its dark side keeps 4.5:1
against the dark one, so a dot also keeps 3:1 on a tinted fill, such as a
calendar event. A side that already has that contrast keeps the stored color, a
person hue takes its person pair, and any other value stays as it is.
`Calendar` draws its month dots and year indicators this way.

## App color in Cloud

A Cloud app declares one six-digit `accent`. Cloud derives the app ink and
both selection fills from it, for light and dark mode. The app ink keeps at
least 4.5:1 contrast (WCAG AA) on its own fills and on the shared surfaces. A
light accent, such as yellow `#eab308`, is darkened only as far as needed. Any
six-digit accent works. See
[Define an application](/en/docs/build/define-app#set-the-application-appearance) and
[Styling and accessibility](/en/docs/frontend/styling-and-accessibility#keep-color-roles-independent).

Each app's icon in the app bar carries a third derived color, the color on
the canvas. It lies directly on the open app's tinted gradient, so Cloud
darkens the accent in light mode and lightens it in dark mode only until it
keeps 3:1 (WCAG 1.4.11) against every stop of that gradient and the hover fill
on them. An app that declares `iconColor` uses it
for its icon instead of the accent; the icon color changes nothing else. An app
without either uses the same palette tone as its tile in the app grid. The app
bar editor's tiles keep the same 3:1 for their glyphs. Names, counts, and the
bar's own controls stay neutral.

The palette has seven tones: blue `#2563eb`, emerald `#059669`, olive
`#4d7c0f`, amber `#d97706`, rose `#e11d48`, cyan `#0891b2`, and terracotta
`#c2410c`. It has no violet or plum, which mean AI, and no grey, which reads as
black. The tones keep their places, so an app keeps its tone when one changes.

Plum means AI. `--k2b-ai-accent` (`#8e1b6f` light, `#f0abdc` dark) and
`--k2b-ai-surface` mark AI surfaces, which also carry ✦ or the
word "KI", so no app color may look like it: keep the accent, the icon color,
and every background stop at least 20° of OKLCH hue away from both AI accents. Near-gray
colors carry no hue and are fine. Only the Assistant, the AI app itself, may
use plum. In the Cloud repository the `ai-color` check enforces this for every
built-in app and, stricter, for the palette: no tone from violet to plum
(270–360° OKLCH hue) and no grey.

One named case widens this to "plum means machine-written": a chat message
that an automation or another chat wrote for the person sits on
`--k2b-chat-machine-surface`, the AI accent mixed into `--k2b-surface-muted`
at 8 % in light and 10 % in dark mode. Text on it keeps 15.9:1 in light and
12.0:1 in dark mode. The token is set on chat messages, the only place it may
be spent; the `ai-color` check reports a stronger token and any other place
that mixes the two by hand.

A suggestion that an automation account wrote, such as a mail draft, keeps the
AI color until a person takes it over. The open suggestion names that account.

## Import

```css
@import "@k2b/ui/global.css";
```

The hooks are CSS custom properties on a `.k2b-ui` scope. Nothing else needs
importing.

## Accessibility

- Selected ink on the selection fill keeps at least 4.5:1 contrast, and so do
  descriptions and counts on a selected navigation row.
- Color is never the only signal. A filter chip names its value, a status
  badge has a label, and a link has an underline.
- Selection keeps its semantics: `aria-current`, `aria-selected`,
  `aria-checked`, or `aria-pressed` say what is selected, not the fill.
- Keyboard focus keeps the platform focus ring on every control, also on a
  selected one.
- In forced-color mode, where fills disappear, the selected tab and view tab
  are underlined, and the chosen value of a segmented control takes the
  system's selection colors.

## Runtime

The colors are plain CSS. They work in the server response, need no browser
code, and follow the light and dark theme of the `.k2b-ui` scope.

## Example

Set the hooks for light and dark mode on an element inside the `.k2b-ui`
scope, so selected text stays readable in both themes:

```css
.teal-app {
  --k2b-app-workspace-selected: #e8f8f6;
  --k2b-app-workspace-active: #0d7b6f;
  --k2b-row-selected: #effaf9;
}

.k2b-ui[data-theme="dark"] .teal-app,
.k2b-ui.k2b-dark .teal-app,
.dark .k2b-ui .teal-app {
  --k2b-app-workspace-selected: #123133;
  --k2b-app-workspace-active: #14b8a6;
  --k2b-row-selected: #112c2e;
}
```

```tsx
import { Button, FilterToggle, ViewTabs } from "@k2b/ui";

<div class="teal-app">
  <ViewTabs
    label="Views"
    current="board"
    items={[
      { id: "board", label: "Board", href: "?view=board" },
      { id: "list", label: "List", href: "?view=list" },
    ]}
  />
  <FilterToggle label="Only mine" icon="ti ti-user" active href="?mine=0" />
  <Button>Create task</Button>
</div>
```
