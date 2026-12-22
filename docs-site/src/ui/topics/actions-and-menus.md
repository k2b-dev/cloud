---
thumbnail: actions
---

# Actions and menus

Where deeds stand: the page's deeds in the head, an entry's deeds in its row and behind its "…", the same deeds on a right-click, and a small panel behind a button. A deed is a `Button`; more deeds wait in a `Menu`.

## Deeds in the head and in the rows

Offers of a workshop. The head holds the views, a hint on the refresh button, a filter menu with two toggles, a view menu with one choice and two toggles, and the one main action, "Neues Angebot", a menu of its own. Each row has a star that is pressed or not and its deeds behind "…"; a right-click or a long press on the row opens the same menu. Switch the state: "Open" shows the offer the address names beside the list with its own deeds, "Sending" turns "Senden" while it sends, and "Menu" and "View" open the menus.

<Example recipe="actions" height="560" default="List" />

- Use `Nav primary`, the "+" beside the app's name, to create an entry. Put the open record's main action in its header as a tinted primary button with `floats`. Pass the same action to `Workspace primary` on the phone.
- A default `Button` (`secondary`) has a soft neutral fill in both themes. Hover darkens it in light mode and lightens it in dark mode. Destructive actions keep their warning colour.
- A deed that cannot be taken now is `disabled`, and a sentence beside it says why, such as the `Notice` "Freigabe fehlt".
- A deed under way is `busy`: the button keeps its width, its look and the focus, and takes no second press.
- A toggle is `pressed`: `true` on, `false` off. Never on a link or on the primary action.

## Tile buttons

Place `TileButton` controls in `Inline wrap` to share a line. Each tile asks for 12 rem and grows to fill any space left on that line. A single tile fits a narrower column.

Choose a location, tick any enclosures and create a document. The status row shows the result. Choose the workshop to enable its inspection report. The preview button toggles the summary of the current selection.

<Example recipe="tile-buttons" height="542" />

## On the phone

Every control of a head stays on the phone, a `Popover` and a `Menu` alike. Only the twin of `Workspace primary` (`floats`) and a detail's close × beside its way back (`closes`) leave the head there, and the page's own "…" marked `Menu hosted` where the host repeats it in its bar (Cloud's phone bar, see `V2WorkspaceNavigation` `menu`). A head that folds deeds into its own "…" sets that "…" right before its close × (`closes`), so the head ends in "…", then ×, and the Tab key goes the same way.

## Menu or popover?

### Menu

- The person picks one deed or one option, and the menu closes.
- Entries, sections under a heading, a choice with a tick, toggles, a submenu, a red deed after a line.
- The same entries go to the row's "…" and to its `Menu.Context`.
- A deed with further choices, such as "Später" with its times in a selection's bar, is an `Action` with `items`: as a button it opens them as a menu, and where the bar folds it into its "…" it is a submenu there, on the phone the next step of the sheet.

### Popover

- The person looks at more about one thing next to the button: a short preview, details.
- A panel of primitives (`Facts`, `Text`, `Check`) under a title. A filter is not one: a Popover in the head leaves on the phone, so a few filters are a `Menu` with ticked entries, and a list people really filter has a `FilterBar` ([Filter, sort, group](/en/ui/v2/filter-sort-group)).
- Pass text or a short JSX preview to `tip`. The hint follows the button's light or dark theme on hover and keyboard focus. Keep the button's name and any essential facts available without the hint. Use a panel for links, buttons, or other controls.

```tsx
<Popover tip={<span><strong>Alex Chen</strong> · Purchasing</span>}>
  <Button onClick={openContact}>Alex Chen</Button>
</Popover>
```

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Button

Use `primary` once per page. Its label and icon share one opaque colour on a light tint with a matching edge. Hovering or pressing fills the button. Blue is the default. Apps with `appearance.primary: "ai"` use plum. A custom `Workspace` accent supplies its own readable ink, tint and edge. The default secondary button stays neutral. Use `ghost` and `text` for quiet actions and `busy`, `pressed` and `disabled` for state.

Use `ai` for an assistant action such as “Untersuchen” on a failed run. Its plum tint turns solid while pressed. It may stand beside a primary action. Use the verb alone because assistive technology announces “Assistant” as the description.

Give a destination an `href`. Buttons, menu items, path steps, linked text, record IDs, segments and toast links render anchors through `Link` from `@k2b/ssr/nav`. The `@k2b/ssr` peer package provides this browser code. You can use these controls in a client-only Solid app. Ordinary links work without JavaScript. Cloud handles eligible page changes in the shell. Use `onNavigate` when a component owns the change locally, for example to switch between two views in the same list. Modified clicks still open a browser tab.

Bind the mutation that changes the data, created with `mutation.create()` from `@k2b/stdlib/solid`:

```tsx
<Button mutation={save} action={() => save.mutate(vars)} failed="Nicht gespeichert">
  Speichern
</Button>
```

`action` runs on a press, alongside `onClick` when given. Pending and loading make the button busy, including when a form or hotkey starts the mutation. For a form, call `save.mutate()` in `onSubmit` (its mutation reads the fields) and bind `<Button type="submit" mutation={save}>Speichern</Button>`; leave `action` out so a press submits only once.

Each new failure shows one toast with Retry: it repeats the failed call with its variables and never runs `action` again, so it cannot act on what is selected by then. When every button bound to the mutation is gone, hidden, disabled or busy, it does nothing and says so. Pass what the deed is about as `vars` (a snapshot nothing changes later; it is not copied); a form's save takes no `vars` and reads its fields when it runs, so a Retry never overwrites newer edits. Put what follows a success in the mutation's `onSuccess`. A mutation of your own (an adapter) without `failure()` gets the toast without Retry. The toast uses the page toaster, or a detached region when there is no Workspace. `failed` is the app's final sentence, or `(error) => error.message` to show the server's own words; without it the toast says "That did not work." ("Das hat nicht geklappt." in German). Success, abort and a failure already present at mount report nothing. Do not toast again in `onError` when a Button reports.

A deed every row runs on its own, such as a delete or a revoke, gets one mutation per row id, created with `mutation.keyed((id) => …)` in the list's component so a re-rendered row keeps its running call, and rows run in parallel. Several buttons may bind one mutation only when one call at a time is right, such as a reorder: only the pressed button turns busy, and its failure shows one toast whose Retry repeats that call; a press on another row while one runs is dropped. A call no button started (a form's Enter, a hotkey) makes every bound button busy and is reported once.

Use `danger` for irreversible actions. The default button uses red text and an icon on a pale tint. Ghost and text buttons keep their transparent background. Ask with `Dialog.confirm` before acting. Its destructive primary button stays solid red. Group related actions in a `DangerZone`.

A toast reports a deed; a fixable error belongs at its place. Set `failed={false}` when a field error or `Notice` reports it there. The Button never aborts work: a dialog's Cancel calls `save.abort()`.

A `ghost` button with words that starts a value, such as "Datei hinzufügen" alone in a record's value or a picker's "Hinzufügen" after its chips, is marked `flush` (`Button flush`, `Popover flush`, `Menu flush`). Its words stand on the text edge, where the value's text starts, and its surface reaches 8 px past them on both sides, out over the edge. 8 px is the gap of a line of chips, so beside a chip it covers nothing, and when it wraps to its own line it still starts on the edge. It holds wherever the value stands: as the value of `Facts` (a menu that chooses a model), in a line inside a line, and directly in a column. A button at the end of a head or a bar keeps its plain inset.

<Props of="Button" />

### TileButton

A single tile fills the space its parent gives it. The page arranges the tiles. The visible `label` names the control. An optional `description` explains it. Use an `icon` or a decorative `visual` such as a profile picture.

- Use `onClick` for an immediate action. Set `pressed` for a toggle. A button never submits the form.
- Pass `href` for a link. As with `Button`, `onNavigate` can handle a plain click within the same origin. Modified clicks keep the browser's link behavior. Set `current` for the current page.
- Give all tiles in one radio group the same `name`, a different `value` each and a shared selection. Each tile has `checked={selected() === item.id}` and `onChange={setSelected}`. Tab enters the group once. Arrow keys move the choice. Confirm with a separate action.
- A checkbox calls `onChange` with a boolean. Each tile has its own `checked` value.
- For a group of pictures such as avatar templates, set `labelHidden` and provide a `visual` on each radio tile. The input keeps the label as its accessible name. The same option works for a checkbox.

<Props of="TileButton" />

### Tools

Use `Tools` to group icon buttons and menus in the corner of a card or at the top of a board column. The group adds no padding or divider. Each button is 28 px tall and has a 44 px touch target.

For a choice of views, put `<Tools label="View">` in `Bar.end`. Give each icon button a `label` and set `pressed` to indicate the current view. The buttons share a background, with a separate touch target for each view. See the [article list](/en/ui/v2/recipe/article-table).

<Props of="Tools" />

### ActionBar

Keep actions for one item within reach, for example **Open** in a search preview. Place the bar last in the scrolling column. Mark one action as `primary` and use `folds` for actions that can move into the phone menu.

<Props of="ActionBar ActionBarAction" />

```tsx
<ActionBar
  label="Project actions"
  actions={[
    { label: "Open project", href: "/projects/atlas", primary: true },
    { label: "View activity", href: "/projects/atlas/activity", folds: true },
  ]}
/>
```

### SelectionBar

When an action only has room for its icon, its label appears on hover or keyboard focus. Actions with a visible label need no duplicate hint.

Act on selected rows. Keep the bar last in the list’s `Pane` even when `count` is zero. It appears on selection without moving the rows. Escape calls `onClear`.

<Props of="SelectionBar SelectionAction" />

In this excerpt, `selected()` holds the selected IDs. Pass a snapshot to the move dialog so a later change to the selection cannot change which items move.

```tsx
<SelectionBar
  count={selected().size}
  onClear={() => setSelected(new Set())}
  actions={[{ label: "Move", icon: "folder", onClick: () => openMoveDialog([...selected()]) }]}
/>
```

Offer `all` only when the server can act on every matching row across pages. If the operation fails, keep the selection and pass `failure` with the reason and a safe retry.

### SplitButton

A main way with a menu of the other ways beside it, such as "Neue Aufgabe" with "Neuer Termin" and templates: two buttons joined into one shape, each a Tab stop of its own; the chevron opens the menu. As the page's main action it is `primary` and `floats`: on the phone the floating button stands for the main way and the head keeps the other ways behind a "…", so no way is lost. A button whose only deed is its menu is a `Menu` with words instead.

<Props of="SplitButton" />

### Menu

A single column scrolls within the space beside its trigger. This keeps the entry that opens a submenu in view even in a short window.

More deeds behind a button or behind "…": items, sections, one choice, toggles and submenus. An entry may carry a data `color`, such as the colour of an area in a filter: a dot before its words, in place of an icon; it adds nothing to the entry's name. An entry whose `onClick` returns a Promise keeps the menu open and turns until it settles. The one entry that stands apart from the deeds around it, such as making something with the assistant, takes an `accent` from the data palette: its words and its symbol in that colour, a little towards the ink, so the words keep 4.5:1 on the menu and on a marked entry, light and dark. `danger` and `disabled` take its place; use it for one entry of a menu at most.

Set `submenuBelow: true` on an entry with `items` in the last row of a wide menu to open a separate menu below the parent. In a short window the two menus move up together and each level can scroll. The phone keeps its sheet navigation.

An entry can also open a `panel`, such as a `DatePicker`, as its next step: `panel: menuPanel((close) => …)`, which brings the panel's code along, so a menu without a panel loads none of it. The panel is a dialog of its own: it takes the place of the menu the entry stands in (on the phone a sheet of its own), under a head that leads back. Its keys and focus are its own, so the arrows walk a calendar, not the menu; Escape and the back button lead back to the entry. An entry that sets a value through its submenu or panel shows that value with `current` at its end, in the app's colour, in place of `meta`. A choice whose options say enough by themselves, such as offered times with the one set now ticked, may go without a heading (`title: ""`).

<Props of="Menu MenuItem MenuSection" />

### Menu.Context

The same menu on the thing itself: a right-click or a long press at the pointer, Shift+F10 or the context menu key at the thing. On the phone it opens as a sheet, like every menu there, by a long press or by the menu key; with `title` and `label`, the sheet names the deed and the thing in its head, such as "Status ändern" over the card's title. It adds no wrapper, so a `Row` stays a child of its `List`.

<Props of="Menu.Context" />

### Popover

A panel behind a button: Escape and a press outside close it, the focus moves in and back. With `tip`, a hint after a moment on hover or focus. The panel is at most as high as the room on the side it opens on, so its end stays in the window, and a longer content scrolls inside it.

Menus, popovers and drawers keep their room and their drag in registered custom properties. `popupPropertiesScript`, an inline script in the page's `<head>`, registers them before the first paint. Cloud puts it in the head of every page; a page outside Cloud adds `<script>${popupPropertiesScript}</script>` itself. Without it the page works the same, but the first popup registers them after the page is drawn, and WebKit then restyles the whole page once.

<Props of="Popover" />

### Kbd

A shortcut as one quiet hint, such as ⌘ K on a Mac and Strg K elsewhere: its keys in one thin chip in the meta type, one meta line high and on the baseline of the words beside it, so it never makes a line taller. Assistive technology hears the keys by name. A menu entry shows its shortcut with `keys: menuKeys("mod+d")`, which brings the keycaps along, so a menu without shortcuts loads none of them.

The markup is the same on every device: a shortcut whose caps differ by keyboard holds both, and the one that does not show is not rendered, so it is not heard either. `keyboardPlatformScript`, an inline script in the page's `<head>`, sets `<html data-k2-keyboard="apple">` on a Mac, iPhone or iPad before the first paint, and the Apple caps show. Cloud puts it in the head of every page; a page outside Cloud adds `<script>${keyboardPlatformScript}</script>` itself. Without it a page shows Strg + K. An explicit `platform` shows that keyboard only.

<Props of="Kbd" />

## Not in v2 yet

A head whose controls do not fit beside its title folds the last ones into "…" with #4392. Until then, write `// k2b-ui gap: #4392 (bar fold)` where a head has more controls than room.

## Do and don't

### Do

- Give a row's "…" and its `Menu.Context` the same list of entries.
- Name every icon button and every "…" with `label`, such as "Aktionen für Regal Archiv". A button with words takes a `label` only where the words alone do not say enough; it begins with the words, such as "Öffnen: Hausordnung" for "Öffnen".
- Put deeds that destroy last, with `danger`; the line before them comes by itself.
- Say why a deed is disabled, in the sentence beside it.

### Don't

- Put a second `primary` on a page, or confirm a dialog with `Workspace primary`.
- Hide a deed only in `Menu.Context`; not everyone right-clicks.
- Open with `onClick` what has an address; give the entry an `href`.
- Build a menu or panel of your own from a `Band` or a `Section`, or switch views with a segmented control: views are `Tabs`, a segmented control only chooses a value.

## Next

[Things and people](/en/ui/v2/identity)
