---
thumbnail: form
---

# Forms and input

Fields people fill in and send. Every control has a name; a `Field` holds its question and feedback, an error stands at its field, a conflict blocks saving, and each page has one primary button.

The focus ring follows the keyboard target. When Tab moves from the text to a password toggle or a clear button, the ring moves to that button. The same applies when the arrow keys move focus to a tag.

Long `Field` and `Setting` labels wrap to at most two lines, including a name without spaces. Longer names end in an ellipsis; the complete label still names the control. String labels supply their own title hint; for inline JSX, pass the plain text as `labelText`. Short labels keep their single 20 px line. In a form bar, `Text` beside a mark in `Inline` ends in an ellipsis on one line; pass the complete name as its `title`. Picked things and the button that adds one, such as Cloud's people picker, stand in `Inline wrap`: in a narrow field the button wraps under the chips instead of running past the field's edge.

Put `Field` and `Field.Row` directly in a `Section` when a detail form has a topic heading. Use `Band` for fields without a section title; the fields keep their labels, hints and errors in either container. A short form directly in a pane's column, such as an entry beside its list, needs no container: each field and field row keeps 12 px from what stands above it, as in a section or a dialog, so a hint never sits on the next field's label.

Use `<Input variant="subtle" value="25,90" align="end" end="€" inputMode="decimal" />` for a suggested price people usually keep. A dashed line marks the value or placeholder. Hover or focus reveals the ordinary field without moving its text. For a longer note, add `multiline`. Empty fields without a placeholder, errors and disabled fields keep their ordinary appearance. Use the default `Input` when entering a value is the main task.

Use `<Select variant="subtle" options={states} value={state()} />` for a choice in the same record. Its value has the same underline until the list opens or the field receives focus or hover. A single-line subtle `Input` placed directly in a table cell fits a dense row.

An editable record can already have a label and an error in separate columns. In that case pass the label's target `id`, `invalid` and the error's id as `describedBy` to `Input`. A surrounding `Field` supplies its own control id. Use `onInput` to keep the draft as typed and `onCommit` to parse or format it when the browser fires `change`.

For attachments, see [FileDrop and FileDropTarget](/en/ui/v2/content#parts).

## A form on its own page

A new source with required fields, a range limit, an option and a switch. The server answered the last save with an error at the address and at the interval, and someone else changed the source meanwhile: the conflict is a `Notice` with a way out, and "Speichern" stays dimmed until it is solved. Switch the state: a fresh form, errors at their fields, and the save under way.

<Example recipe="form" height="600" default="Conflict" />

## A form beside a list

A new appointment, opened from the Nav's "+" ("Neuer Termin") as a `Pane detail`, so the week's appointments stay in view while it is filled in. Creating stays the page's one primary, so the form saves with a default button in its own footer. On the phone the form is the page, with one way back to the list. A form that opens over the page is a `Dialog`; see [Dialogs and overlays](/en/ui/v2/dialogs-and-overlays).

<Example recipe="form-detail" height="640" default="Filled" />

## A form in a dialog

Sharing a file: "Öffentlich teilen" opens a dialog with a short form. `Field.Beside` sets its labels in one column of 132 px beside their controls, so the controls start on one edge and the form reads down it; a hint or an error stands under its control. The group decides by its own width, not by the window's: below 428 px, as in the phone's sheet, its labels stand over their controls as in every `Field`. The dialog takes the label column's room by itself: 560 px instead of 480, so the five values of how long the link holds fit. What the link will allow stands quiet in the dialog's foot, beside its one primary. Switch the state: the dialog open, and open after the password was refused.

<Example recipe="dialog-form" height="560" default="Folder" />

## A settings page

Sign-in of an administration: the state first as key numbers with colour, symbol and word, then the settings by topic. A setting with a value per kind is a table; every other setting is a `Setting` row, with its name and hint on the left and its value in a column beside them, so the values stand in one line and read at a glance. The page saves as a whole: a changed setting says what it was. Switch the state: nothing changed yet.

<Example recipe="settings-page" height="720" default="Changed" />

## Settings with more than text

The sign-in settings of an app: a field that goes back to its default through the deed at the end of its label line, a choice the operator fixed (a dimmed `Select`), allowed domains as tags, a logo, an icon, an accent colour, how dark the background is, a code from another device, and questions that open in place. The values live in a `createDraft`; a change brings the `UnsavedBar`. Switch the state: nothing set yet, every control locked while a save runs or for a person who may only read, and one change not saved yet.

<Example recipe="settings" height="760" />

## Rows of several fields

The positions of an offer: each row is one box in field height, quiet vertical lines part its fields, and space parts the rows. A state (filled by AI, missing, wrong, locked) stands on its cell; a long text makes its cell grow. Tab goes from cell to cell, Enter in the last cell of the last row adds a row, and Alt+Up or Alt+Down moves a row. `RowBox` follows the width of its column: below its columns' least widths the rows stack in floors, the text over the whole width and the other fields under it with their labels, and where even that is too narrow, a derived amount such as the net price goes. Use it for two or more fields per row that people add and move; one value per row is a `Field`, and data to read is a `Table`. Its cells hold the real `Input` and `Select`, which take the cell as their field.

<Example recipe="row-box" height="480" default="Positions" />

## Errors, conflicts and saving

- **At the field:** a server error or "Pflichtfeld." goes into the `error` of its field. It replaces the hint and keeps the hint's room, so the buttons under the field stay where they are, and it marks the control.
- **Required and optional:** `required` keeps the form from being sent empty; it adds no visible mark automatically. A field that may stay empty says "optional", or its unit, in `optional`.
- **Conflict:** what blocks the whole form, such as a change by someone else, is a `Notice tone="warn"` above the fields with the deed that solves it. The save button is `disabled` while it lasts.
- **Saving:** `Button busy` while the save runs. The button keeps its width and focus, and a second press does nothing.
- **Unsaved changes:** settings that change stored values keep them in a `createDraft` and save with the `UnsavedBar`, last in the form's `Pane`. It floats at the bottom of the pane, in the middle (across the pane on the phone, above the safe area), and shows only while something changed, in the one look of the floating bars (the page's primary blue with white words, in light and dark): a dot, "**1 Änderung** nicht gespeichert", a quiet "Verwerfen" and "Speichern". While it shows, the pane keeps a room of its own at its bottom and the column ends above that room, so it covers no field, scrolled or not, also where a `Canvas` draws the form; nothing moves when it comes. A save that throws keeps it with the reason and "Erneut versuchen": the reason takes the room of the count (cut there; a press or a tap on it shows it whole in a panel, on the phone a sheet), so "Verwerfen" never comes under the pointer that pressed "Speichern", and a retry moves neither button. A save that takes a step first names it with `saveLabel` ("Vorschau" for a schema change checked in a dialog); its `onSave` resolves `false` when the person steps back, and the bar and the changes stay. Escape discards and asks first when more than one change would go. Leaving the page with changes asks first: a page swap with `Dialog.confirm`, a reload or a closed tab with the browser's own question.
- **One primary:** a form that makes something new has "Speichern" as its one primary in its pane's `foot`, the main action last. On a wide screen the foot is a bar at the end of the content, its buttons at the end of the form's column. Marked `footFixed`, it stands fixed on the phone at the bottom of the window across the whole width, its buttons 48 px high, whatever scrolls; the page keeps 24 px and the bar free under its end and a focused field scrolls above the bar, so the bar covers no field, and toasts and a `ProgressTray` stand above it. An on-screen keyboard covers the bar. A form whose foot saves needs no `UnsavedBar`; where a pane has both, the `UnsavedBar` stands 8 px above the foot on the phone. While the marked foot shows, `Workspace primary` does not float, so the page has one main action. The author marks at most one foot a page shows; a marked foot beside an open detail, under `hidden` or in a `wideOnly` pane does not count, so a list and its detail may both mark theirs. In development a second one that shows is a console warning. The author decides which form takes a foot; nothing counts fields. A page whose main action stands at the top right of its head on a wide screen gives the head's buttons `wideOnly` and the foot `footPhoneOnly` and `footFixed`: the foot is not drawn from 1024 px on, so each width shows the action once (recipe `form-head-action`). Settings with the `UnsavedBar` have no foot.

## Choice or select?

### Choice

- A few options (two to four), all visible at once.
- The person compares them before choosing, such as who does the work.
- Inside a `Field` the field's label is its question.
- People to choose show their face: give an option a `person`; the option is still named by its words.
- With `multiple` several options can be chosen, as boxes; the form sends one entry for each.
- With `multiple inline` a few short options stand as one row of chips to press, such as the days of a week. A chosen chip stands in the accent, with its tint and its edge. Give each option a `short` form ("Mo"), and its `label` ("Montag") still names it. The row wraps on a narrow column.

### SegmentedControl

- Two to five short values side by side, such as the format of an image ("JPEG", "PNG", "WebP") or a unit.
- A choice of a value, never a way between views: views are `Tabs`.
- Takes one line; the values are words, not sentences.
- A value the page is about, such as the kind of account above a sign-in form, is an address of its own: give every option an `href`, and each value is a link, the chosen one current, so reload and back keep it. `wide` lets the values fill the whole width, each as wide as its words and the rest shared in equal parts.

### Select

- Many options, or options that come from data, such as customers.
- Takes little room; `placeholder` says what to pick.
- An option that cannot be chosen now is `disabled`; so is the whole select while it cannot be changed.
- `multiple` for a set of options in a column of settings, such as the fields a finalised record needs: the field stays one line with the chosen words, and the list stays open while a person picks. Values that people type or order are `TagsInput`.
- A single selected label wraps so you can read the words that distinguish similar choices.
- A long address, such as a sender, keeps its start and its domain and gives way in the middle; the whole address is its hint.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code. Buttons are in [Actions and menus](/en/ui/v2/actions-and-menus).

### Field

The label accepts inline content, such as a coloured required mark when the form's design calls for one. Pass its plain text as `labelText` for the title hint, available in server markup too. The native label or `aria-labelledby` names the control from the rendered content. Keep it readable as one accessible question; `required` still declares whether the control needs a value.

Omit `label` (or pass `null`) for a control that names itself, such as a consent `Check`: the Field adds only its hint or error below the control, with no empty label line or unnamed group, and keeps the control aligned in a `Field.Row`.

Names one control with a label, a hint or an error, and "optional" or a unit, or one deed at the end of its label line (`action`, such as "Auf Standard zurücksetzen"); `Field.Row` puts fields side by side with label bottoms and control tops aligned even when a label wraps or only one field has a hint or error, and stacks independent fields on the phone. `Field.Beside` sets the labels of a short form, such as a dialog's, in one column of 132 px beside their controls while the group is at least 428 px wide; narrower they stand over their controls. In it, a field's `action` stands under its label, and a control that names itself (`Check`) or a `Field.Row` starts on the controls' edge. An `action` with `href` leads elsewhere, such as "Passwort vergessen?", and reads as a link in the link colour. An error carries the alert sign before its words.

<Props of="Field Field.Row Field.Beside" />

### Setting

Use `compact` for a short value aligned to the end of the row. Pass the previous value as `was` while the draft differs. Set `required` on the `Setting` to mark its control as required, just as on a `Field`. A label without a hint or error sits level with its value.

One setting of a settings page: name and hint on the left, the control in a column of 300 px beside them, "geändert · vorher …" under it; one column on the phone.

<Props of="Setting" />

### UnsavedBar

Put the bar last in the form’s `Pane`. Bind `draft` to the same `createDraft` instance as the fields.

<Props of="UnsavedBar UnsavedChanges" />

Return the stored values from `onSave` if the server normalized them. Throw a user-facing error on failure so the draft stays editable and the bar offers a retry. If a preview is cancelled, return `false` to keep the draft without showing an error.

### RowBox

Edit several fields per row, such as a description and a quantity. Keep each row object stable while editing so its input keeps focus.

<Props of="RowBox RowBoxColumn" />

### Control sizes

Below 1024 px, text-entry fields are 44 px high with 16 px input text, including selects, dates, times, colour codes, one-time codes and searches. This is the default from the server page onward; focus, errors and disabled fields keep the same size. Textareas keep their rows and growth; tags can wrap onto further lines. From 1024 px, fields keep their desktop size of 36 px with 13 px text.

Compact buttons keep their 28 px size. Text-entry fields in bars and filter editors use the phone size too; a bar in the content flow makes room for its field. Heads, status rows and footers keep their frame heights, and a folded search keeps its 36 px icon width. A wide touch screen keeps the desktop field sizes.

### Input

A text field of one line or several (`multiline`), a number, an address or a search. A field of several lines shows `rows` lines at least (3 by default) and grows with its words up to ten lines, then it scrolls. With `multiline rows={1}` it starts at the same height as a single-line input. `autofocus` gives the focus to the one field a page is for, such as the code on a page of its own: the server's markup carries it, and a field rendered anew in the browser takes the focus itself without scrolling, unless the person already put it elsewhere. Never in a dialog or beside other content.

Use `<Field label="Width" optional="px"><Input type="number" /></Field>` to put the unit at the right edge of the label above the input. For a unit beside the value, use `<Input align="end" end="€" />`. The amount uses right-aligned tabular figures. A unit or symbol keeps the input's usual padding. A button can extend into that space.

The one amount a dialog or form is for, such as the sum of a payment, takes `amount`: its value in 24 px figures at the end of a field of 48 px, at every width, its unit (`end="€"`) quiet beside it in 18 px. Use it once per dialog; the other fields, other amounts too, keep their size. The table recipe shows it in its state "Paying" ([Lists and tables](/en/ui/v2/lists-and-tables)).

A code value, such as a key, a token or the name of a secret, takes `mono`: its text in the monospace font, in the field's own size. A secret to enter, such as an API key, is `type="password"` with `reveal`, and with `mono` where its value is code: an eye at the end shows the value as text and hides it again. The eye keeps one name, "Show password" (in German "Passwort anzeigen"), and `aria-pressed` says whether the value shows; Tab reaches it, Space or Enter switches it, and nothing moves when it does. While the value shows, the browser checks no spelling, so the value goes to no spelling service, and no keyboard corrects or capitalises it, also in a form that asks for autocorrect. The value stands nowhere in the page but in its field, and the server's page already carries the hidden field with its eye. Each field starts hidden.

Fields and choices in a `<fieldset disabled>` look disabled like fields that are `disabled` themselves. Use it while a whole form is locked, not for a short save: there `busy` on the button is enough.

<Props of="Input" />

### Select

One choice from many options, in a list that opens; with `multiple` several, shown as one line of words.

<Props of="Select SelectOption" />

### Combobox

To select a known item from an asynchronous search, use `Combobox` with
`allowCustom={false}`. Bind `value` to the text being edited. Update the
stored ID only when the user chooses or clears an item. A single menu row
shows a loading indicator, an empty result or an error with a retry button.
Use `variant="plain"` when the surrounding surface already frames the input.
The suggestion list keeps its normal surface and keyboard navigation.

```tsx
const [text, setText] = createSignal(customer()?.label ?? "");

<Combobox
  label="Customer"
  variant="plain"
  allowCustom={false}
  value={text()}
  load={findCustomers}
  onChange={(text, item) => {
    setText(text);
    if (item) setCustomer(item);
  }}
  onClear={() => setCustomer(undefined)}
/>
```

Use `onClear` when clearing a selection also removes a stored ID. Typing an empty search only changes the query.

Suggest spellings while someone types. In the [form example](/en/ui/v2/forms-and-input#form), choose **Maker** and replace the text in **Hersteller** with `Holz`. The list offers **Holzwerk Brandt** and **Holzland**.

<Props of="Combobox" />

- Use the arrow keys to highlight a suggestion. Click it or press Enter to select it. Tab leaves the suggestion unselected. During text composition, keystrokes stay with the input method.
- Escape closes the list and keeps the text. Press Escape again to restore the last accepted value. **Leeren** clears the field and returns focus to it.
- By default, Enter with no highlighted suggestion or leaving both the field and its list accepts free text. Set `allowCustom={false}` to restore the last accepted value when someone leaves without choosing.
- While editing, an update to `value` changes the displayed text. Outside an edit, it also sets the value to restore. Focus on the list’s retry button still counts as editing.

Filter suggestions in `load`. A search starts 200 ms after typing stops and cancels the previous request. The list opens over the page, shows placeholders after 150 ms of waiting and offers **Erneut versuchen** if the request fails.

### TagsInput

Several short values, such as domains or server addresses, appear as chips in one field. Enter adds the typed text even when it matches part of a suggestion. To pick a complete value from `suggestions`, click it or highlight it with the arrow keys and press Enter. The list omits values already in the field. Retyping a value in a different case keeps the original chip.

Pass `onDone` to show a check at the right of the field. With text in the input, the check adds the value through `onChange` and keeps the editor open. With an empty input, the check calls `onDone`. Enter does the same unless a suggestion is highlighted.

Set `disabled` while saving. For plain tags, the input clears when the new tag appears in `value`. If saving fails, show the error beside the field. The person can press the check again without retyping the tag.

With `type="email"` it takes e-mail addresses: a comma, a semicolon or a paste of several turns them into chips, `Name <address>` and `"Berg, Anna" <address>` as well. A value is the address in the form it came in, and the same address in other letters is one chip. A text that is no address stays in the field with a sentence why, and the form is not sent until it is fixed. While a person types, an address becomes a chip when a separator closes it; the last one when they press Enter, paste or leave the field. Every `TagsInput` takes at most `max` values (200 addresses by default, as one To of Mail) and says how many it left out. Long values wrap inside their chip, leaving its remove button visible. Each chip's button is named for what it removes; Backspace in the empty field takes the last one back, and a status says what was added or removed.

<Props of="TagsInput" />

### ImageInput

One image with its preview, a button to choose or change it and one to remove it; a dropped or pasted file counts as chosen.

<Props of="ImageInput" />

### Slider

A number on a range, such as an opacity or a zoom, with the number as it reads at the end, followed by its `unit` (such as `px`); `onCommit` saves when a drag ends. On a phone the slider is 44 px high, so a finger takes it.

Set `resetValue` to let people double-click the track or thumb to restore
a setting. For example, `resetValue={photo().originalZoom}` follows the
current photo. The slider applies its usual limits and step, calls
`onChange`, then calls `onCommit` if the value changed. Resetting the
form still restores the original value of an uncontrolled slider.

<Props of="Slider" />

### ColorInput

A colour: its swatch and code in one line, and the given swatches. The swatch opens a panel with a surface of saturation and brightness and a hue slider. A colour that is one of a few, such as a space's, takes `custom={false}`: only the row of square swatches, one Tab stop, the arrows move and Enter picks. `preview` stands before them: what the colour marks, such as the space's `Mark` with `color` set to the chosen value, so it follows each pick. A colour that may also be none, such as an option's, takes `none`: "Keine Farbe" is the first swatch, named and reached by the arrows as the others, chosen while `value` is empty; picking it sends `""`. Beside the picker of an own colour, the code stays empty and the swatch shows the same slash while there is no colour; a code typed in becomes the colour.

A swatch that is a tone of the named data palette (`dataColorTones[name].light`) is named by its colour in the page's language, such as "Smaragd", shows that name as a tip, and is drawn in its light step on a dark page, as its chips are. An own colour can bring its name as `{ value, label }`; a swatch without a name says its code. The value stays a hex code either way.

For a narrow inspector, use `compact`. Six presets, the optional empty
swatch (`none`), and the custom colour button fit in one row at 240 px.
Tab moves from the presets to the button. The button opens the colour
area, hue slider, and code field together. Escape returns focus to the
button. Use `custom={false}` to offer only the swatches.

<Props of="ColorInput" />

### IconInput

Use `<IconInput value={icon()} onChange={setIcon} />` in a `Field` or `Setting` to choose one Tabler icon. The field shows the icon and its name. On a phone the picker opens as a sheet. The arrow keys move through the grid, Enter picks and Escape closes the picker without changing the value.

The catalogue opens on **Recommended**. Typing searches all groups unless you chose a group yourself. **All** removes that filter. German names follow the page language, and English names and keywords work in either language.

The catalogue returns a full class such as `"ti ti-book"`. Clear selection sends `null` to `onChange` and leaves an empty form value. Set `clearable={false}` to keep a choice. For a smaller set, pass `options` such as `[{ value: "book", label: "Book", icon: "ti ti-book" }]`. These options have no groups and keep their own labels and values, so this one sends `"book"`.

<Props of="IconInput" />

### CodeInput

Use `CodeInput` for a verification or pairing code. Click or tap any box to start typing, or paste the entire code. The six boxes accept digits by default. In a narrow field the boxes shrink in width and keep their height. Choose `characters="alphanumeric"` to allow letters too. For a pairing code shown on another device, set `autocomplete="off"` to suppress suggestions from messages.

Use [CodeFigure](/en/ui/v2/content#parts) to display a code and [CodeField](/en/ui/v2/forms-and-input/code-field) to edit source text or a query.

<Props of="CodeInput" />

### CodeField

Code or a query to write, in mono with a number at the start of each line. The field never knows the language: the app draws each line with `line`, its words in `CodeField.Token` by kind, and a wavy line under a mistake. The kinds are `keyword`, `function`, `string`, `number`, `comment`, `operator` and `table`, a name of a table the code reads (or of another thing it names as a whole), in green; every kind keeps 4.5:1 on the field, light and dark. A drawing changes colours only, so every letter stays over the field's own. `markedLine` puts a line's number in the colour of wrong; the error itself is the `Field`'s.

`foot` is a row inside the field's frame, under its lines past a line, in the small type of the interface, such as "Nur lesen" and where the caret stands. Its parts stand in a row; of several, the last stands at the end.

`plain` takes the frame away: no edge, no corners, no ring outside, and the field reaches from one side of its place to the other, as in a console whose page is the editor. The place draws the lines around it, so none stands twice. A focused plain field shows an edge of 2 px inside, over the numbers and the text, in the colour of focus; a wrong one an edge of 1 px inside in the colour of an error. In forced colours both stay as outlines in the system's colours, the wrong one dashed.

The field shows `rows` lines and grows to `maxRows`, then scrolls, numbers and text together. On a desktop a long line scrolls sideways; on the phone (below 1024 px) it wraps, and its number stays at the top. Code reads from the left also on a page that reads from the right.

`onKeyDown` sees every key before the field (not while an input method composes a character); `preventDefault` keeps the key from the field. Tab types two spaces (`tabInserts`); Escape, then Tab leaves the field, so the keys never trap a person in it. `onCaret` says the caret's line and character, both from 1, an emoji counted as one.

A `popup` stands under the line of its place `at`, at its column, also in a wrapped line, and flips above where the window ends. It holds `CodeField.Option`s, their words in mono, each with an `icon` for its kind where the app gives one; the focus stays in the field, so the app walks them in `onKeyDown` and names the one the keys stand on in `popup.active`. `popup.foot` is a line under the choices, such as "Felder von rechnungen · ↵ einsetzen · Esc schließen": it stays in view while they scroll and describes the list to assistive technology. In the [query console example](/en/ui/v2/screens/code-field), choose `Suggestions` to try completion or `Worst` for long lines, emoji and right-to-left text.

A chosen suggestion goes in through the handle's `replace(from, to, text)`: the field types it as a key would, so `onInput` follows, the caret stands after it, and undo takes it back. Setting `value` instead would clear the browser's undo. While an input method composes a character, `onInput` says `composing`: the drawing follows, but suggestions wait for the call without it, which comes once the character is done. A `value` the app sets meanwhile waits until then too. Line ends count as "\n", and every offset is one in that text. In a `Field`, the field takes its `name` and `required`, so a form sends the text and an empty required field is invalid.

<Example recipe="code-field" height="520" default="Query" />

<Props of="CodeField CodeField.Token CodeField.Option CodeFieldPopup CodeFieldHandle CodeFieldInput CodeFieldCaret" />

### DateInput

A day, typed as the person reads it ("24.11.2026", also "heute" or "+3"), or picked from the calendar its symbol opens. The form gets the date key; text that is no date marks the field and keeps the form from sending.

Set `weekday` to show the short weekday alongside the date, for example “Mi., 16.12.2026” in German. Only the date is editable. The form still sends `2026-12-16`.

<Props of="DateInput" />

### TimeInput

A time of day, in the size of an `Input`. People type it as they write it: "9", "930", "9:30", "14 Uhr" or "2:30 pm". It applies on Enter or when the field is left, and shows as the locale writes it. Up and Down move it by `step` minutes, a quarter by default. With `dayEnd`, the end of a span such as opening hours may be "24", the midnight that ends the day. The form gets "HH:MM". Text that is no time marks the field and keeps the form from sending.

<Props of="TimeInput" />

### DateTimeInput

A moment, such as the start of a span: a `DateInput` and a `TimeInput` side by side under one label, also on the phone. The field's label names the pair, and "Tag" and "Uhrzeit" name each part. The form gets "YYYY-MM-DDTHH:MM" once both parts are there; while one is missing it gets nothing, and the other part stays as typed.

<Props of="DateTimeInput" />

### DatePicker

One month of days to pick from, inside a popover or a sheet: the arrows by day and week, PageUp and PageDown by month, Home and End to the week's ends, the locale's names and first weekday, and always six weeks. With `time` it adds hour and minute.

<Props of="DatePicker" />

### Check

One thing on or off; `switch` when it acts at once. A `description` says under its words what turning it on does.

A Field's `error` describes the Check, marks its input invalid, and turns the box's border red until the error clears.

<Props of="Check" />

`labelHidden` keeps the label as the accessible name while hiding its words and gap; the Check is as wide as its box, with the same input hit area.

### Choice

One choice from a few options, all visible. With `cards`, the group uses the [same radio tile](/en/ui/v2/actions-and-menus#tile-buttons) as `TileButton`. To place each tile yourself or supply a preview, use one `TileButton type="radio"` per value with a shared name. This replaces the former `ChoiceTiles` group. `CheckboxCard` stays available for a checkbox field with supporting content.

A Field's `error` describes each option, marks its input invalid, and turns checkbox and radio borders red until the error clears.

<Props of="Choice" />

### SegmentedControl

Use `compact` for a 32 px track in a dense toolbar. Touch targets stay 44 px tall. An option with `icon` and `iconOnly` keeps its label as its accessible name and hint.

A few short values side by side on one grey track, as tall as a field, one of which is chosen: the format of an image, a unit, a size. It chooses a value and never switches between views, which is `Tabs`. It is one radio group with one Tab stop on the chosen value; the arrows move and choose. The chosen value is lifted on the surface with a control's edge, and every value keeps its weight and width, so choosing moves nothing. It is as wide as its values. Directly in a column it stands on the text edge; in a `Field` the field's label names it and its `name` is sent with the form.

When every option has an `href`, the values are links and the current value carries `aria-current`. With `disabled`, the links keep their names and selection but have no destination and leave the tab order.

<Props of="SegmentedControl" />

### Rating

Stars from 1 to 5 to rate something, such as a visit: five large stars as one radio group. It is one Tab stop; the arrows move and choose, Space and Enter choose the star in focus, and Enter on the chosen star sends the form, as on any radio. Each star is named by its value ("3 von 5 Sternen"). A star is 56 px high and 44 to 96 px wide, so a thumb meets it on the phone, where the row still fits. A chosen star fills in the amber of a toggle that is on; amber is for the choice alone, so the stars under a pointer preview in neutral ink and the choice stays amber beneath them. A given rating in `readOnly` stays on the scale from 0 to 5. The `Field` around it gives the question, `required` (the form is not sent without stars), the hint (such as the reading "4 von 5 · Gut") and the error. With `readOnly` it shows a given rating as small stars in a line, one picture with its words; an average such as 4.2 fills part of a star.

<Props of="Rating" />

### DangerZone

The deeds of a settings page that cannot be taken back, at its end: deleting, handing over, archiving for good. A frame with a thin edge in the colour of wrong, a row per deed with its title, a sentence of what it removes and that it cannot be undone, and its button at the end in the colour of wrong. Its frame ends the section it closes, so that section draws no line under it. Ask with `Dialog.confirm` before the deed acts.

<Props of="DangerZone DangerItem" />

## Not in v2 yet

- `DateInput` takes no `disabled`.
- An image cropper: `ImageInput` makes a square picture of the chosen file, or what its `transform` returns.
- A template editor with a preview: until it ships, a field shows the v1 `TemplateEditor` in a `Dialog`.

Until they ship, use the nearest part and write `// k2b-ui gap: …` at that place.

## Do and don't

### Do

- Put every control in a `Field`; give it a `label` unless the control names itself. Use `Field.Row` for fields side by side, which stack on the phone, and one `Field.Beside` for the fields of a short form in a dialog, so their controls start on one edge.
- Put an error at its field, and a conflict in a `Notice` that names the deed.
- End a form with a page of its own in its pane's `foot`: "Abbrechen", then the save. Mark the foot with the page's main action `footFixed`, so it stays in reach on the phone. A short form whose save stays in reach on the phone may end in a plain `Bar` right after the fields instead; as the pane's last part it draws no line below. A bar or a section right before a pane's `foot` keeps its line where the foot shows: the foot counts as what follows, a floating bar does not, and a `footPhoneOnly` foot counts only on the phone.
- Show `busy` while saving, and `disabled` while saving cannot work.

### Don't

- Write a red line of your own under the form, or set a label column of your own with CSS or a media query; `Field.Beside` switches by its own width.
- Mark required fields with a star; mark the optional ones.
- Use a second primary button on the same form.
- Confirm a form with `Workspace primary`.

## Next

[Lists and tables](/en/ui/v2/lists-and-tables)
