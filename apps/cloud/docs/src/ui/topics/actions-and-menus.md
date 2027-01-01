---
thumbnail: actions
---

# Actions and menus

Where actions stand: the page's actions in the head, an entry's actions in its row and behind its "…", the same actions on a right-click, and a small panel behind a button. An action is a `Button`; more actions wait in a `Menu`.

## Actions in the head and in the rows

Offers of a workshop. The head holds the views, a hint on the refresh button, a filter menu with two toggles, a view menu with one choice and two toggles, and the one main action, "New quote", a menu of its own. Each row has a star that is pressed or not and its actions behind "…"; a right-click or a long press on the row opens the same menu. Switch the state: "Open" shows the offer the address names beside the list with its own actions, "Sending" turns "Send" while it sends, and "Menu" and "View" open the menus.

<Example recipe="actions" height="560" default="List" />

- Use `Nav primary`, the "+" beside the app's name, to create an entry. Put the open record's main action in its header as a tinted primary button with `floats`. Pass the same action to `Workspace primary` on the phone.
- A default `Button` (`secondary`) has a soft neutral fill in both themes. Hover darkens it in light mode and lightens it in dark mode. Destructive actions keep their warning colour.
- Hover paint shows only under a pointer that hovers (`@media (hover: hover) and (pointer: fine)`). After a tap a part looks as it did before; focus, press and a chosen state show on every device.
- An action that cannot be taken now is `disabled`, and a sentence beside it says why, such as the `Notice` "Approval missing".
- An action under way is `busy`: the button keeps its width, its look and the focus, and takes no second press.
- A toggle is `pressed`: `true` on, `false` off. Never on a link or on the primary action.

## Tile buttons

Place `TileButton` controls in `Inline wrap` to share a line. Each tile asks for 12 rem and grows to fill any space left on that line. A single tile fits a narrower column.

Choose a location, tick any enclosures and create a document. The status row shows the result. Choose the workshop to enable its inspection report. The preview button toggles the summary of the current selection.

<Example recipe="tile-buttons" height="542" />

## On the phone

Every control of a head stays on the phone, a `Popover` and a `Menu` alike. Only the twin of `Workspace primary` (`floats`) and a detail's close × beside its way back (`closes`) leave the head there, and the page's own "…" marked `Menu hosted` where the host repeats it in its bar (Cloud's phone bar, see `V2WorkspaceNavigation` `menu`). A head that folds actions into its own "…" sets that "…" right before its close × (`closes`), so the head ends in "…", then ×, and the Tab key goes the same way.

## Menu or popover?

### Menu

Keep up to seven actions in a plain list. For longer menus, put two to five related actions together. Lead with the most frequent actions without a heading. Give each following group a short translated name such as “Share” or “Move and copy”. Use `title` in a `Menu` section and `sectionLabel` in a `Dropdown` section. The heading also names the group for screen readers, including in context menus and phone sheets.

Put **Copy Cloud ID** with sharing and links. Otherwise put it last in the first group or just before the destructive actions. Keep destructive actions last, in red and apart from the rest. They need no heading of their own. Space separates the groups. Do not draw lines between them.

For a selection with many actions, `StatusRow selection.menu` receives the entries that did not fit. Return those entries in groups, keeping their handlers and disabled states.

Count a submenu once and check its contents separately. Exclude value and resource pickers, app and account switchers, and search results. The `menu-groups` check reads array literals and literal spreads. A nearby `menu-groups: allow <reason>` comment explains a genuine exception. In development, menus also warn about long lists assembled at runtime.

- The person picks one action or one option, and the menu closes.
- Entries, sections under a heading, a choice with a tick, toggles, a submenu, a red action set apart at the end.
- The same entries go to the row's "…" and to its `Menu.Context`.
- An action with further choices, such as "Later" with its times in a selection's bar, is an `Action` with `items`: as a button it opens them as a menu, and where the bar folds it into its "…" it is a submenu there, on the phone the next step of the sheet.

### Popover

- The person looks at more about one thing next to the button: a short preview, details.
- A panel of primitives (`Facts`, `Text`, `Check`) under a title. A filter is not one: a few filters are a `Menu` with ticked entries, and a list people really filter has a `FilterBar` ([Filter, sort, group](/en/ui/v2/filter-sort-group)).
- Pass text or a short JSX preview to `tip`. The hint follows the button's light or dark theme on hover and keyboard focus. Keep the button's name and any essential facts available without the hint. Use a panel for links, buttons, or other controls.

```tsx
<Popover tip={<span><strong>Alex Chen</strong> · Purchasing</span>}>
  <Button onClick={openContact}>Alex Chen</Button>
</Popover>
```

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Button

Give a page one `primary` button: the action most people came for. Everything beside it is `secondary`, and actions inside rows and heads are `ghost`.

A button without words needs a `label`. It is the button's name and its tip. If the button can be disabled, say why with `reason`; the button then shows the reason on hover and focus.

#### Details

**Variants.** `secondary` is the default. `ghost` and `text` are for quiet actions. `ai` marks an action the assistant does with the person, such as “Investigate” on a failed run, and may stand beside the primary one. Write only the verb: assistive technology adds “Assistant” by itself.

**A day or number that changes.** Set `evenDigits` where the words name a value that changes while the button shows, such as “Extend until 04/01/2027”. All digits then have one width, and the button keeps its place.

**Words that change.** Pass the other words in `reserve` where a button changes them while it shows, such as `reserve={["Create channel", "Try again"]}` on “Start chat” in a dialog with a choice. The button is as wide as the longest from the start, so nothing beside it moves.

**Tip.** A button without words shows its `label` in a tip: on hover after a moment, on the next button at once, and on keyboard focus at once. A press, Escape or an open menu closes it, and a touch never opens it. Use `tip` for shorter words, such as `label="Open invoice IN-1840"` with `tip="Open"` in a list. On a button with words, `tip` adds what the words leave out. For a symbol you draw yourself, set `aria-label` and `data-k2-tip={tipText()}`; never use the browser's `title`. Older code that still has a `title` on a button or link without visible words gets the same tip: the page takes the `title` over on the first hover or focus and uses it as the name where there is none.

**Links.** Give a button that leads to an address an `href`, never an `onClick`. It is then a real link that also opens in a new tab. Add `onNavigate` when the page changes only a part of itself, such as another view of the same list.

**Saving and other server calls.** Create the call with `mutation.create()` from `@k2b/stdlib/solid` and bind it:

```tsx
<Button mutation={save} action={() => save.mutate(vars)} failed="Not saved">
  Save
</Button>
```

- The button is busy while the mutation runs, also when a form or a shortcut started it. `action` runs on a press.
- In a form, call `save.mutate()` in `onSubmit` and write `<Button type="submit" mutation={save}>Save</Button>`. Leave `action` out, or the form is sent twice.
- A failure shows one toast with **Try again**. `failed` is its sentence; use `(error) => error.message` for the words of the server. Without `failed` the toast says “That did not work.”
- Trying again repeats the same call with the same `vars`. Pass a snapshot, not a live object. A form's save takes no `vars` and reads its fields when it runs, so newer input is kept.
- Set `failed={false}` when a field error or a `Notice` reports the failure at its place. Do not also show a toast in `onError`.
- Put what follows a success in the mutation's `onSuccess`. The button shows no message for a success or an abort, and never stops a call: a Cancel button calls `save.abort()`.
- An adapter around another kind of mutation gets a **Try again** only if it offers `failure()`.

**The same action in every row.** Create one mutation per row with `mutation.keyed((id) => …)` in the component that holds the list. Rows then run side by side, and a row that is drawn again keeps its running call. Bind several buttons to one mutation only if one call at a time is right, such as a reorder: the pressed button turns busy and the others take no press.

**Dangerous actions.** Use `danger` for what deletes, removes or revokes something, also when a trash can bring it back, and ask first with [`Dialog.confirm`](/en/ui/v2/dialogs-and-overlays/dialog-confirm). This also holds for a quiet button of a symbol alone, such as a bin or an × that removes a member from a group. Closing, resetting a filter, the × of a chip and a “Discard” beside **Save** stay quiet. An action as data takes `danger` too, such as the `action` of a `Row`, the `actions` of a `Section` or a `Notice`, and the deeds of a selection in a `StatusRow`: it is red at every place that draws it, and stays red as an entry when a bar folds it into its “…”. Group several of them in a [`DangerZone`](/en/ui/v2/forms-and-input/danger-zone), which is red by itself.

**A button in place of a value.** Mark a `ghost` or `text` button that stands where a value would, such as “Add file” in a record's facts, with `flush`. Its words then line up with the values around it. `Menu` and `Popover` have the same prop. Do not use it in a head or a bar.

<Props of="Button" />

### TileButton

Use tiles when people choose between a few options that need a symbol or a short explanation. For more than about six options use a [`Combobox`](/en/ui/v2/forms-and-input/combobox); for a plain action use a [`Button`](/en/ui/v2/actions-and-menus/button).

One below the other, tiles may stand directly in a section, a dialog, its form or a popover; they keep the same edge as a field there. Put them in `<Inline wrap>` to share a line: they grow to fill it and wrap when they get too narrow. A tile that chooses does nothing else: confirm the choice with a separate button.

#### Details

- **One of several:** `type="radio"`. Give all tiles of the group the same `name`, each its own `value`, and `checked={selected() === item.id}` with `onChange={setSelected}`. Wrap the group in an element with `role="radiogroup"` and an `aria-label`. Tab enters the group once and the arrow keys move the choice.
- **Any of several:** `type="checkbox"`. `onChange` receives `true` or `false`.
- **An action:** `onClick`. Add `pressed` for a toggle. A tile never submits a form.
- **A link:** `href`. Set `current` on the page that is open.
- **A picture above the words:** `picture`, drawn from the shapes of [Picture](/en/ui/v2/forms-and-input/picture), when people have to understand the difference first. With `onClick` such a tile answers a question with one click, so only **Cancel** stands below. Do that only if an undo follows or nothing has happened yet; otherwise use a [Choice](/en/ui/v2/forms-and-input/choice) and the button of the dialog. Two to four tiles share an `<Inline wrap>`; three need a dialog with `wide`.
- **Only a picture:** set `labelHidden` and pass a `visual`, for example to choose an avatar. The `label` stays the name for assistive technology. These tiles are square and as wide as their column, so put them in a grid with fixed columns instead of an `Inline`.

<Props of="TileButton" />

### Tools

Use it to place small icon buttons and menus outside a head or a row, for example in a table cell, on a card or above a board column. A `Row` and a `Bar` make their buttons small by themselves and need no `Tools`.

Every icon button needs a `label`. For a choice of views, give the group a `label` too.

#### Details

- **Choice of views:** put `<Tools label="View">` in the `end` of a `Bar` and set `pressed` on every button. The buttons then share one background, as in the [article list](/en/ui/v2/screens/article-table).
- On a touch screen each button reacts to an area of 44 px, although it looks smaller.

<Props of="Tools" />

### ActionBar

Use it for the actions on one item that people read or scroll through, such as a message in a search preview. For actions on several selected rows use a [`SelectionBar`](/en/ui/v2/actions-and-menus/selection-bar); on a page with a head, put the actions in the head instead.

Place it last in the scrolling column, for example as the last child of a `Pane`. Mark at most one action as `primary`. It is a white pill like the other floating bars; the primary action has blue words.

#### Details

- **Phone:** the bar takes the full width and shows no shortcuts. Actions with `folds` move into a “…” menu, and `short` replaces a long label. The primary action always stays visible, so do not fold it.
- **Shortcuts:** `keys` only shows the text. The app has to listen for the keys itself.

<Props of="ActionBar ActionBarAction" />

### SelectionBar

Use it for what people can do with the rows they selected in a list or table. For a single item use a menu in its row or an [`ActionBar`](/en/ui/v2/actions-and-menus/action-bar).

Place it last in the `Pane` of the list and keep it there while `count` is `0`. It then appears without moving the rows.

The bar is a small white pill. The number of selected rows stands in a blue circle on the left, and a screen reader hears it as "5 selected". The `primary` action has blue words; every other action shows its symbol and names itself in a tooltip. The tooltip of the button that clears the selection names the Escape key.

#### Details

- **Too little room:** the other actions move into the “…” menu, the last one first, then “Select all”. After that the words of the `primary` action end in an ellipsis; they stay its accessible name and its tooltip. The `primary` action, the number and the button that clears the selection always stay. Every action needs an `icon`.
- **Long list:** where the list does not scroll by itself, such as on the phone or with a `Pane side` column below it, the bar stays at the bottom of the window while rows are selected, also once the list is scrolled out of view. It stands above the other bars at the bottom. The app needs no CSS for this.
- **Deleting:** put it in `more` with `danger` and ask first. Among the `actions` it has a red symbol, and red words if it is the main one.
- **Keyboard:** the bar is one Tab stop and the arrow keys move inside it. Escape calls `onClear`, but closes an open menu or dialog first.
- **Not possible now:** set `disabled` and say why in `reason`, such as “One of the entries is locked”. The reason shows on hover, focus and touch, screen readers read it, and in the “…” menu it stands under the action.
- **While an action is `busy`**, the rest of the bar and the filters of the list are locked.
- **Failure:** keep the selection and pass `failure` with the reason and a retry. The bar shows a red sign in place of the number, the reason, and “Try again”.
- **The whole list:** pass `all` only if the server can act on every matching row, not just on the loaded ones.
- **New filter or sort order:** decide in the app whether the selection still holds; the bar does not clear it.

Open a dialog with a copy of the selection. A later change to the selection then cannot change what is moved:

```tsx
<SelectionBar
  count={selected().size}
  onClear={() => setSelected(new Set())}
  actions={[{ label: "Move", icon: "folder", onClick: () => openMoveDialog([...selected()]) }]}
/>
```

<Props of="SelectionBar SelectionAction" />

### SplitButton

Use it when one action is right most of the time and a few others start the same kind of thing, such as “New task” with “From a template”. If no action is the usual one, use a [`Menu`](/en/ui/v2/actions-and-menus/menu) with words instead.

`label` names the arrow button, so say what the menu offers: “Other ways to start”.

#### Details

- The action and the arrow are two Tab stops.
- As the page's main action, set `variant="primary"` and `floats`, and pass the same action to `Workspace primary`. On the phone the floating button then replaces the action, and the menu stays in the head behind a “…”.

<Props of="SplitButton" />

### Menu

Keep the one main action outside the menu. Name what each entry does, and put a deleting entry last with `danger`.

#### Details

- **Entries that take time:** return the Promise from `onClick`. The menu stays open and the entry shows its progress until the call ends.
- **A choice:** use a section with `choice` and `onChoose`. Set `title: ""` when the options explain themselves.
- **A value set in a submenu:** show it with `current` at the end of the entry. It takes the place of `meta`. Where the entry has too little room, the value is cut before the name of the entry.
- **A calendar or another panel:** `panel: menuPanel((close) => …)` opens it as the next step, and Escape leads back to the menu. Call `close` when the person has chosen.
- **Colours:** `color` shows the data colour of a thing, such as a calendar. `accent` sets one entry apart, such as an action of the assistant; use it once per menu at most.
- **A filter:** on a menu without words, `marked` draws the small mark that a filter has while it narrows a list. Set it while the choice differs from the usual one, and say the same in the `label` or in an entry such as “Restore default”.
- **Nothing moves under an open menu:** `onOpenChange` tells you when it opens and closes. Hold back a warning above its button until it closes.
- **A wide menu:** set `submenuBelow: true` on an entry in the last row so its submenu opens below instead of beside it.
- **Phone:** the menu is a sheet from the bottom, and a submenu is its next step.

<Props of="Menu MenuItem MenuSection" />

### Menu.Context

Use it to repeat the actions of a row or card on a right-click. It is only a shortcut: people do not see it, so the same actions must also stand in a visible “…” menu. Pass the same `items` to both.

#### Details

- Wrap exactly one element. It gets no extra element around it, so a `Row` stays a direct child of its `List`.
- **Keyboard:** Shift+F10 or the context menu key opens it on the focused element.
- **Touch:** pressing and holding opens it. On the phone it is a sheet; `title` and `label` are its heading, such as “Change status” above the name of the card.
- For the rows of a `Table` use its `menu` prop. It serves all rows with one menu.

<Props of="Menu.Context" />

### Popover

Use it to show a little more about one thing without leaving the page, such as details or a short preview. For a list of actions use a [`Menu`](/en/ui/v2/actions-and-menus/menu); for a longer form or a decision use a [`Dialog`](/en/ui/v2/dialogs-and-overlays/dialog).

A panel with one or two fields ends in its `foot`: “Clear” and “Save”, the main button last and `primary`. Never build that row from a `Bar`, which draws a line.

With `tip` it is a short hint on one element. Never put information there that people need: a touch screen shows no hover.

#### Details

- **Closing:** Escape and a press outside close the panel, and the focus returns to the button. To close it yourself, for example after a choice, control it with `open` and `onOpenChange`.
- **Long content** scrolls inside the panel. The buttons of a `foot` stay in view under it.
- **Phone:** the panel is a sheet from the bottom.
- **A colour or an icon** in the panel is chosen inside it: the picker of a [`ColorInput`](/en/ui/v2/forms-and-input/color-input) or an [`IconInput`](/en/ui/v2/forms-and-input/icon-input) takes the place of the content, and an arrow leads back. The panel stays where it is and grows only as far as the window allows.
- **Icon buttons** already show their `label` as their tip and need no `Popover`.
- **Outside Cloud:** add `<script>${popupPropertiesScript}</script>` to the page's `<head>`. Without it everything works, but Safari recalculates the whole page once when the first menu, popover or drawer is used. Cloud pages already contain the script.

<Props of="Popover" />

### Kbd

Use it to tell people about a shortcut, in a sentence or beside an action. It only shows the keys; the app has to react to them.

Write `mod` for the main key: it becomes ⌘ on a Mac and Ctrl elsewhere. Do not write the symbols yourself.

#### Details

- **In a menu:** use `keys: menuKeys("mod+d")` on the entry.
- **Outside Cloud:** add `<script>${keyboardPlatformScript}</script>` from `@k2b/ui` to the page's `<head>`. Without it a Mac shows Ctrl too. Cloud pages already contain the script.
- Set `platform` only to explain the keys of one certain keyboard.
- Assistive technology reads the names of the keys, such as “Command K”.

<Props of="Kbd" />

## Not in v2 yet

A head whose controls do not fit beside its title folds the last ones into "…" with #4392. Until then, write `// k2b-ui gap: #4392 (bar fold)` where a head has more controls than room.

## Do and don't

### Do

- Give a row's "…" and its `Menu.Context` the same list of entries.
- Name every icon button and every "…" with `label`, such as "Actions for Archive shelving". A button with words takes a `label` only where the words alone do not say enough; it begins with the words, such as "Open: House rules" for "Open".
- Put actions that destroy last, with `danger`; the line before them comes by itself.
- Say why an action is disabled, in the sentence beside it.

### Don't

- Put a second `primary` on a page, or confirm a dialog with `Workspace primary`.
- Hide an action only in `Menu.Context`; not everyone right-clicks.
- Open with `onClick` what has an address; give the entry an `href`.
- Build a menu or panel of your own from a `Band` or a `Section`, or switch views with a segmented control: views are `Tabs`, a segmented control only chooses a value.

## Next

[Things and people](/en/ui/v2/identity)
