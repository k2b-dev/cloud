---
thumbnail: form
---

# Forms and input

Fields people fill in and send. Every control has a name; a `Field` holds its question and feedback, an error stands at its field, a conflict blocks saving, and each page has one primary button.

The focus ring follows the keyboard target. When Tab moves from the text to a password toggle or a clear button, the ring moves to that button. The same applies when the arrow keys move focus to a tag.

Long `Field` and `Setting` labels wrap to at most two lines, including a name without spaces. Longer names end in an ellipsis; the complete label still names the control. String labels supply their own title hint; for inline JSX, pass the plain text as `labelText`. Short labels keep their single 20 px line. In a form bar, `Text` beside a mark in `Inline` ends in an ellipsis on one line; pass the complete name as its `title`. Picked things and the button that adds one, such as Cloud's people picker, stand in `Inline wrap`: in a narrow field the button wraps under the chips instead of running past the field's edge.

Put `Field` and `Field.Row` directly in a `Section` when a detail form has a topic heading. Use `Band` for fields without a section title; the fields keep their labels, hints and errors in either container. A short form directly in a pane's column, such as an entry beside its list, needs no container: each field and field row keeps 12 px from what stands above it, as in a section or a dialog, so a hint never sits on the next field's label.

Use `<Input variant="subtle" value="25,90" align="end" end="€" inputMode="decimal" />` for a suggested price people usually keep. The value or placeholder reads as plain text, without a line or a frame. Under the pointer it gets a light surface and a pencil; on touch the pencil always shows. Focus brings the ordinary frame without moving the text. For a longer note, add `multiline`. The field grows with its words; in a dialog, `still` with `rows` keeps its height, so nothing below it moves while a person writes. Empty fields without a placeholder, errors and disabled fields keep their ordinary appearance. Use the default `Input` when entering a value is the main task.

Use `<Select variant="subtle" options={states} value={state()} />` for a choice in the same record. Its value reads as plain text beside its arrow until the list opens or the field receives focus. A single-line subtle `Input` placed directly in a table cell fits a dense row; there the cell's tint takes the place of the pencil.

An editable record can already have a label and an error in separate columns. In that case pass the label's target `id`, `invalid` and the error's id as `describedBy` to `Input`. A surrounding `Field` supplies its own control id. Use `onInput` to keep the draft as typed and `onCommit` to parse or format it when the browser fires `change`.

For attachments, see [FileDrop and FileDropTarget](/en/ui/v2/content#parts).

## A form on its own page

A new source with required fields, a range limit, an option and a switch. The server answered the last save with an error at the address and at the interval, and someone else changed the source meanwhile: the conflict is a `Notice` with a way out, and "Save" stays dimmed until it is solved. Switch the state: a fresh form, errors at their fields, and the save under way.

<Example recipe="form" height="600" default="Conflict" />

## A form beside a list

A new appointment, opened from the Nav's "+" ("New appointment") as a `Pane detail`, so the week's appointments stay in view while it is filled in. Creating stays the page's one primary, so the form saves with a default button in its own footer. On the phone the form is the page, with one way back to the list. A form that opens over the page is a `Dialog`; see [Dialogs and overlays](/en/ui/v2/dialogs-and-overlays).

<Example recipe="form-detail" height="640" default="Filled" />

## A form in a dialog

Sharing a file: "Share publicly" opens a dialog with a short form. `Field.Beside` sets its labels in one column of 132 px beside their controls, so the controls start on one edge and the form reads down it; a hint or an error stands under its control. The group decides by its own width, not by the window's: below 428 px, as in the phone's sheet, its labels stand over their controls as in every `Field`. The dialog takes the label column's room by itself: 560 px instead of 480, so the five values of how long the link holds fit. What the link will allow stands quiet in the dialog's foot, beside its one primary. Switch the state: the dialog open, and open after the password was refused.

<Example recipe="dialog-form" height="560" default="Folder" />

## A receipt with a signature

Use a controlled `SignatureInput` in a `Field`. Sign opens the entire viewport for drawing. Start anywhere outside the controls. Done applies the draft to the form. Closing discards only the draft. Confirm the receipt separately.

<Example recipe="touch-signature" height="680" />

The value is a `SignatureValue` or `null`. Set `allowTyped={false}` only when your workflow requires a drawing. Use `parseSignature` when reading a saved value and `signatureToPng` for a raster copy. A signature alone does not establish identity.

For a guest visit, check access on the server. Clear the draft when the visit ends, becomes hidden or goes offline. If the receipt changes, ask the guest to review it again. If a reply is lost, check the original submission before retrying. Try the [reception workflow](/en/ui/pwa/examples?flow=reception) with fictional data.

## Scan a ticket

Mount `QrScanner` after the person starts the camera. Return `true` from `onResult` to accept a code and stop, or `false` to keep scanning. Validate the text against the expected format and check permissions and previous use on the server. Provide a manual way to search if the camera is unavailable. Try [admission](/en/ui/pwa/examples?flow=admission) with a sample ticket.

Keep the camera and its controls in place when a scan fails. Pass a short correction such as “Invalid ticket. Scan another.” in `error` to replace the instructions. Keep the guest list and a way to stop the camera in the dialog footer.

## A settings page

Sign-in of an administration: the settings by topic. A setting with a value per kind is a table; every other setting is a `Setting` row in the card of its `SettingsCategory`, with its name and hint on the left and its value in a column beside them, so the values stand in one line and read at a glance. The page saves as a whole: a changed setting says what it was, and no row moves. Switch the state: nothing changed yet.

<Example recipe="settings-page" height="720" default="Changed" />

## Settings with more than text

The sign-in settings of an app: a field that goes back to its default through the action at the end of its label line, a choice the operator fixed (a dimmed `Select`), allowed domains as tags, a logo, an icon, an accent colour, how dark the background is, a code from another device, and questions that open in place. The values live in a `createDraft`; a change brings the `UnsavedBar`. Switch the state: nothing set yet, every control locked while a save runs or for a person who may only read, and one change not saved yet.

<Example recipe="settings" height="760" />

## Rows of several fields

The positions of an offer: each row is one box in field height, quiet vertical lines part its fields, and space parts the rows. A state (filled by AI, missing, wrong, locked) stands on its cell; a long text makes its cell grow. Tab goes from cell to cell, Enter in the last cell of the last row adds a row, and Alt+Up or Alt+Down moves a row. `RowBox` follows the width of its column: below its columns' least widths the rows stack in floors, the text over the whole width and the other fields under it with their labels, and where even that is too narrow, a derived amount such as the net price goes. Use it for two or more fields per row that people add and move; one value per row is a `Field`, and data to read is a `Table`. Its cells hold the real `Input` and `Select`, which take the cell as their field.

<Example recipe="row-box" height="480" default="Line items" />

## Errors, conflicts and saving

- **At the field:** a server error or "Required." goes into the `error` of its field. It replaces the hint and keeps the hint's room, so the buttons under the field stay where they are, and it marks the control.
- **Required and optional:** `required` keeps the form from being sent empty; it adds no visible mark automatically. A field that may stay empty says "optional", or its unit, in `optional`.
- **Conflict:** what blocks the whole form, such as a change by someone else, is a `Notice tone="warn"` above the fields with the action that solves it. The save button is `disabled` while it lasts.
- **Saving:** `Button busy` while the save runs. The button keeps its width and focus, and a second press does nothing.
- **Unsaved changes:** settings that change stored values keep them in a `createDraft` and save with the `UnsavedBar`, last in the form's `Pane`. It floats at the bottom of the pane, in the middle (above the safe area on the phone), and shows only while something changed, in the one look of the floating bars: a small white pill with a fine edge, a soft shadow and round ends. The number of changes stands in a blue circle, the only blue area, followed by "changes open", a quiet "Discard" and "Save" in blue words. The page goes on behind it to the bottom edge of its column, as with every floating bar. A field nobody uses may lie behind the bar; the field with the focus stands whole above it, in a text longer than the window the line with the caret, and scrolled to the end so does the last field. Once somebody scrolls away from their field, the page stays there until they write again or go to a field. Apart from that nothing moves when it comes or goes. A save that throws keeps it with the reason and "Try again": a red sign takes the place of the number and the reason stands whole on a line above the buttons. The bar keeps its width, so "Discard" never comes under the pointer that pressed "Save", and a retry moves neither button. A save that takes a step first names it with `saveLabel` ("Preview" for a schema change checked in a dialog); its `onSave` resolves `false` when the person steps back, and the bar and the changes stay. Escape discards and asks first when more than one change would go. Leaving the page with changes asks first: a page swap with `Dialog.confirm`, a reload or a closed tab with the browser's own question.
- **One primary:** a form that makes something new has "Save" as its one primary in its pane's `foot`, the main action last. On a wide screen the foot is a bar at the end of the content, its buttons at the end of the form's column. Marked `footFixed`, it stands fixed on the phone at the bottom of the window across the whole width, its buttons 48 px high, whatever scrolls; the page keeps 24 px and the bar free under its end and a focused field scrolls above the bar, so the bar covers no field, and toasts and a `ProgressTray` stand above it. An on-screen keyboard covers the bar. A form whose foot saves needs no `UnsavedBar`; where a pane has both, the `UnsavedBar` stands 8 px above the foot on the phone. While the marked foot shows, `Workspace primary` does not float, so the page has one main action. The author marks at most one foot a page shows; a marked foot beside an open detail, under `hidden` or in a `wideOnly` pane does not count, so a list and its detail may both mark theirs. In development a second one that shows is a console warning. The author decides which form takes a foot; nothing counts fields. A page whose main action stands at the top right of its head on a wide screen gives the head's buttons `wideOnly` and the foot `footPhoneOnly` and `footFixed`: the foot is not drawn from 1024 px on, so each width shows the action once (recipe `form-head-action`). Settings with the `UnsavedBar` have no foot.

## Choice or select?

### Choice

- A few options (two to four), all visible at once.
- The person compares them before choosing, such as who does the work.
- Inside a `Field` the field's label is its question.
- People to choose show their face: give an option a `person`; the option is still named by its words.
- With `multiple` several options can be chosen, as boxes; the form sends one entry for each.
- What people compare, such as an amount, stands at the option's `end`.
- An option that is not possible now stays in the list and says why in `unavailable`. Leave it out only if it never applies.
- With `inline` a few short options stand as one row of chips to press: one of a few templates, or with `multiple` the days of a week. A chosen chip stands in the accent, with its tint and its edge. Give each option a `short` form ("Mon"), and its `label` ("Monday") still names it. The row wraps on a narrow column; with `wide` it stays one line that fills the width in equal parts.

### SegmentedControl

- Two to five short values side by side, such as the format of an image ("JPEG", "PNG", "WebP") or a unit.
- A choice of a value, never a way between views: views are `Tabs`.
- Takes one line; the values are words, not sentences.
- A value the page is about, such as the kind of account above a sign-in form, is an address of its own: give every option an `href`, and each value is a link, the chosen one current, so reload and back keep it. `wide` lets the values fill the whole width, each as wide as its words and the rest shared in equal parts.

### Select

- Many options, or options that come from data, such as customers.
- Takes little room; `placeholder` says what to pick.
- From 8 options on, the open list has a search at its top.
- An option that cannot be chosen now is `disabled`; so is the whole select while it cannot be changed.
- `multiple` for a set of options in a column of settings, such as the fields a finalised record needs: the field stays one line with the chosen words, and the list stays open while a person picks. Values that people type or order are `TagsInput`.
- A single selected label wraps so you can read the words that distinguish similar choices.
- A long address, such as a sender, keeps its start and its domain and gives way in the middle; the whole address is its hint.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code. Buttons are in [Actions and menus](/en/ui/v2/actions-and-menus).

### Field

Put every control of a form in a field. It connects the label, the hint and the error to the control, so the control itself needs no `label` or `id`.

- One control per field. For two controls side by side, use two fields in a `Field.Row`.
- On a settings page, use a [Setting](/en/ui/v2/forms-and-input/setting) instead.
- An error belongs in `error`, not in a text of your own below the control. It takes the place of the hint.

`required` marks the control for the browser but shows nothing. Mark the fields that may stay empty instead, with `optional="optional"`.

#### Details

**Label.** A label wraps to two lines and is then cut off. If it holds more than plain text, such as an icon, pass its words as `labelText` too; they become the tooltip. Leave `label` out when the control names itself, for example a [Check](/en/ui/v2/forms-and-input/check) with a consent. The field then only adds the hint or the error.

**Action.** `action` puts one small button at the end of the label, for example “Reset to default”. With `href` it is a link, for example “Forgot password?”. It takes the place of `optional`.

**Form data.** Set `name` on the field and the control sends its value under it. A [Choice](/en/ui/v2/forms-and-input/choice) needs a `name` of its own.

**Side by side.** `Field.Row` keeps the controls on one line, also when only one label wraps. Below 1024 px the fields stand below each other. Use `end` for a button that belongs to the row, such as removing it. Two fields with short values, such as a name and an interval, stay side by side on the phone with `pair`.

**Fields that depend on a choice.** `Field.Swap` puts them in one place, so the dialog keeps its height and its buttons stay where they are when the choice changes. Give it every version and name the one that shows. The others keep what was typed in them, but they are out of reach and not part of the form: a required field in them does not stop the form, and their values are not sent. Give a field that can show an error a `hint`, because the error takes its room. Name a version whose length you do not know before, such as a list of matches, in `scroll`: it then scrolls in the room of the others. Do not put `Field.Swap` in a `Field.Row` with `end`: put it below that row, or give the button a row of its own.

```tsx
<Field.Swap
  shown={kind()}
  versions={{
    send: <Text>You get a key and an example.</Text>,
    fetch: (
      <Field label="Address" hint="In Prometheus format" error={error()}>
        <Input type="url" value={address()} onInput={setAddress} />
      </Field>
    ),
  }}
/>
```

**Labels on the left.** Wrap the fields of a short form in `Field.Beside`. When the form is narrower than 428 px, the labels move above their controls. A [Dialog](/en/ui/v2/dialogs-and-overlays/dialog) becomes wider for it by itself.

```tsx
<Field.Beside>
  <Field label="Name">
    <Input value={name()} onInput={setName} />
  </Field>
  <Field label="Role">
    <Select options={["Viewer", "Editor"]} value={role()} onChange={setRole} />
  </Field>
</Field.Beside>
```

<Props of="Field Field.Row Field.Beside Field.Swap" />

### SettingsCategory

Use one category per topic of a settings page. It shows the title and one sentence, and one card with the [Settings](/en/ui/v2/forms-and-input/setting) of the topic. Put the categories directly in a [Pane](/en/ui/v2/frame/pane) or in a tab of a [SettingsDialog](/en/ui/v2/dialogs-and-overlays#settings-in-one-window).

- Put a consequence that concerns the whole topic in `warning`. It stands at the top of the card.
- Put settings that people need rarely in `rare`. They stand folded at the end of the card.
- For lists, tables and actions, use a [Section](/en/ui/v2/record-and-detail/section).

#### Details

**Narrow columns.** The title stands beside the card when the column has 900 px or more, and above it otherwise. The width of the column counts, not that of the window.

**Rarely needed settings.** While the fold is closed, it says how many of its settings have an unsaved change (`was`). It opens by itself when one of them has an `error`. After a save, the first field of the page with an error then takes the focus, inside or outside the fold. While a person fills in a field or chooses from a list, the focus stays there.

```tsx
<SettingsCategory
  title="Sessions"
  summary="How long people stay signed in on their devices."
  rare={
    <Setting label="Devices per person" default="5" error={errors().devices}>
      <Input type="number" value={devices()} onInput={setDevices} />
    </Setting>
  }
>
  <Setting label="Stay signed in" hint="After that, people sign in again." default="8 h" error={errors().hours}>
    <Input type="number" value={hours()} onInput={setHours} end="h" />
  </Setting>
</SettingsCategory>
```

**Saving.** The category only shows. The page saves with an [UnsavedBar](/en/ui/v2/forms-and-input/unsaved-bar), a dialog with `createSettings()`.

<Props of="SettingsCategory" />

### Setting

Use one setting per line on a settings page, inside a [SettingsCategory](/en/ui/v2/forms-and-input/settings-category) that names the topic. It takes the same controls as a [Field](/en/ui/v2/forms-and-input/field), and `error`, `required`, `name` and `action` work the same way.

- For a form people fill in and send, use a `Field`.
- Set `compact` for a small control such as a switch. It then sits at the right edge.
- A `Check` inside still needs its own `label`. Add `labelHidden`, so the words do not appear twice.

#### Details

**Three fixed places.** A row has a place for its name and hint, one for the previous or default value, and one for the control. Typing, a reset, an error and the save bar do not move another row. Pass `error`, `was` and `action` always, with `undefined` while there is nothing to show: the row keeps their place from the start.

**Long texts.** An error has room for one line more than the hint. A longer error or previous value ends in “…”. The whole text shows under the pointer, and opens over the rows below when the text has the focus. A screen reader always hears all of it. Keep an error to one short sentence.

**Narrow columns.** The row follows the width of its column, not of the window. Below 850 px the previous value takes the place of the hint, and an error comes before both. Below 600 px the control moves under the name.

**Unsaved changes.** On a page that saves as a whole, pass the stored value as `was` while it differs. The row then says “changed · was 7 days”. A draft tells you both:

```tsx
<Setting label="Session length" was={draft.changed("length") ? draft.stored().length : undefined}>
  <Select options={lengths} value={draft.value().length} onChange={(length) => draft.set("length", length)} />
</Setting>
```

**Default value.** Pass what applies when nobody sets the value as `default`, such as `default="8 hours"`. It stands where the previous value does and gives way to it.

**Secrets.** With an `Input type="password"`, the row says only “changed”. It never shows `was` or `default`.

**Numbers and units.** All number fields have the same width. Pass the unit as plain text, such as `end="h"`. A screen reader then hears it with the name: “Stay signed in h”.

**Long values.** A text of several lines starts with three lines at least and keeps its height, then it scrolls. Tags have room for two lines.

<Props of="Setting" />

### UnsavedBar

Use it on a settings page that saves all its changes at once. Keep the values in a `createDraft`, let the fields read and write that draft, and pass the same draft to the bar. The bar appears with the first change and disappears after saving or discarding.

- Put it last in the [Pane](/en/ui/v2/frame/pane) of the form. It only floats there.
- Leave no room for it yourself, also not in a `Canvas` with `height="fill"` that scrolls by itself. The page goes on behind the bar, the field people are in stays above it until they scroll away, and at the end the last field can be scrolled above it.
- A form that creates something new has a save button in the foot of its pane and needs no bar.

#### Details

**Saving.** `onSave` gets all values of the draft.

- Return nothing when the server stored what you sent.
- Return the stored values when the server changed them, for example trimmed a name.
- Throw an `Error` when saving failed. People see its `message`, so write it for them. The changes stay and the button becomes “Try again”.
- Return `false` when people went back from a step before saving. Name that step in `saveLabel`, for example “Preview”. In a dialog, keep these words short (see “In a dialog” below).

What people change while a save is running stays in the draft as a new change.

**Counting.** The draft counts fields, not keystrokes. A field that is back at its stored value no longer counts.

**Discarding and leaving.** On a page, Escape discards too, and asks first when there is more than one change. A dialog or a menu that is open above the page closes first, and the changes stay. Leaving the page, reloading and closing the tab ask as well, so you need no `beforeunload` handler.

**Other changes.** For something that is no form, such as a list of permissions, pass `changes` with `count`, `discard` and `save` instead of `draft` and `onSave`. A page that saves such changes by itself reports a failed save through `changes.failure`, not with a toast beside the bar: the bar shows the reason as it shows its own.

**Typed dates and times.** The draft does not know text that a date or time field refused, or a day without its time. Count that with `pending` of `createTypedFields`, as in a [DateInput](/en/ui/v2/forms-and-input/date-input).

**In a dialog.** A dialog that collects changes, such as a list of who has access, takes the bar as its `foot`. The low line is for an `UnsavedBar` that is the `foot` or stands directly in it: inside an element of your own, such as a `<div>`, the bar stays higher. The line is 44 px high, and 52 px on a phone and on every touch screen. You set no height. Say with `idle` what stands there while nothing is open. The line is as high with it as with open changes, so the first change and the last discarded one move nothing:

```tsx
<Dialog
  title="Access to Northwind"
  open={open()}
  onOpenChange={(next) => !next && close()}
  foot={
    <UnsavedBar
      changes={{ count, discard, save }}
      idle={<Button onClick={close}>Close</Button>}
    />
  }
>
  <AccessList />
</Dialog>
```

In a dialog, Escape belongs to the dialog and not to the bar. Escape and the close button call `onOpenChange`, so ask there before open changes are lost:

```tsx
const close = async () => {
  if (count() > 0 && !(await Dialog.confirm({ title: "Discard your changes?", confirm: "Discard", danger: true }))) return;
  setOpen(false);
};
```

The words of `saveLabel` have to fit beside the number, for example “Save”, “Preview” or “Review changes”. Longer words take a second row, and then the first change moves the dialog.

Without `idle`, show your own buttons while nothing is open. Ordinary buttons are higher than the line, so the foot then changes its height with the first change. After a failed save, the reason stands beside the buttons. If it needs more room, it takes lines above them. The line then grows over the end of the content. The buttons and the content stay where they are, and the covered end can be scrolled into view. A dialog with only a row or two grows upwards instead. The line never covers the field people are writing in, for example when you report a failure through `changes.failure`: the dialog then grows downwards. On a page, `idle` shows nothing.

The `status` and the `footStart` of the dialog stand beside the line, or above it where they do not fit. The line keeps its height with them too, as long as `saveLabel` is short. The same is true for another button that you put into the `foot` next to the bar.

**Show what changes.** With `onShow`, the number and its words become one button. Open a list of the changes there, in the page or the dialog itself and not in a second dialog:

```tsx
const [listed, setListed] = createSignal(false);

<Show when={listed()}>
  <ChangeList changes={changes()} />
</Show>
<UnsavedBar changes={{ count: () => changes().length, discard, save }} onShow={() => setListed(!listed())} />
```

<Props of="UnsavedBar UnsavedChanges" />

### RowBox

Use it when people edit a list and every entry has two or more fields, such as the items of an invoice or a list of bank accounts.

- One value per entry: [TagsInput](/en/ui/v2/forms-and-input/tags-input), or one [Field](/en/ui/v2/forms-and-input/field) each.
- Data to read, or many rows with single cells to change: [Table](/en/ui/v2/lists-and-tables/table).

Keep the rows in a `createStore` and change single fields in it. If you replace the row object on every key, its inputs are created anew and lose the focus.

#### Details

**Cells.** `cell` returns an `Input` or a `Select` without a `Field`. The column gives it the name, the error and `required`. For a value nobody can edit here, return text and set `text`.

**Wrong and missing values.** `state` colours one cell: `error`, `missing`, `ai` for a value the assistant filled in, or `locked`. `problem` is the sentence for it. An `error` shows the sentence under the row; for `missing`, only assistive technology reads it. `locked` changes only the look, so pair it with `text` or a disabled control.

**Rows.** The buttons and menu entries follow the callbacks you pass: `onAdd`, `onRemove` and `onMove`. With `onRestore`, removing a row offers “Undo” instead of being final. `rowName` is the word for one row on the button and in the messages.

**Keyboard.** Enter in the last text field of the last row adds a row. Alt + Up and Alt + Down move the row.

**Narrow columns.** When the columns no longer fit, each row becomes two or more lines: the first column over the whole width, the others below it. Set `width` to the least room a column needs, and `derived` on a calculated value that may disappear when space is very tight.

<Props of="RowBox RowBoxColumn" />

### Control sizes

Fields choose their size by the width of the window. You set nothing.

- From 1024 px, a field is 36 px high with 13 px text. A wide touch screen gets this size too.
- Below 1024 px, it is 44 px high with 16 px text, also in bars and filter editors. This holds for selects, dates, times, codes and searches.
- Heads, status rows and footers keep their height on every screen, and compact buttons stay 28 px high.

### Input

Use an input for text people type. Put it in a [Field](/en/ui/v2/forms-and-input/field), which adds the label, the hint and the error. A search in a toolbar stands alone and takes its name from `label`.

- Several lines: [Textarea](/en/ui/v2/forms-and-input/textarea). Quantities and money: [Number input](/en/ui/v2/forms-and-input/number-input).
- Values from a known list, also one people search: [Select](/en/ui/v2/forms-and-input/select).
- The search in the head of a page: [HeadSearch](/en/ui/v2/frame/head-search).

A placeholder is an example, never the label: it disappears as soon as someone types.

#### Details

**Value.** `onInput` runs on every key and `onCommit` once the change is accepted with Enter or by leaving the field. Both pass a string, also for `type="number"`. Keep the text as typed in your state and parse it in `onCommit` or when saving.

**Error.** Set `error` on the `Field`; it marks the input too, and both parts of a `DateTimeInput`. With the focus the edge turns blue, as on every field, and the message stays. Use `invalid` and `describedBy` only where the label and the error stand elsewhere, for example in a table row.

**Secrets.** Use `type="password"` with `reveal` for a password or an API key, and add `mono` when the value is code. The eye button shows and hides the value. While it shows, spell checking and autocorrect are off, so the value never reaches a spelling service. Set `autocomplete` to `current-password`, `new-password` or `off`.

**Subtle.** `variant="subtle"` is for a value people mostly read and rarely change. It looks like plain text. A value too long for its line ends with “…” until the field has the focus. The pointer brings a light surface and a pencil, and touch always shows the pencil. Focus brings the ordinary frame, and the text stays in place.

**Focus.** Use `autofocus` only when the page exists for this one field, such as a page that asks for a code. Never use it in a dialog or beside other content.

**Search without JavaScript.** Pass `send` with the address to load. The input then is a form of its own, so never put it inside another `<form>`.

**Lock a whole form.** Put the fields in a `<fieldset disabled>`. While a form is only saving, `busy` on its button is enough.

<Props of="Input" />

### Select

Use a select when there are about five options or more, or when the options come from data. A long list brings its own search. For people, groups or products, give it `load`: the field is a search, and matches appear once someone types.

- Two to four options people should compare: [Choice](/en/ui/v2/forms-and-input/choice). Two to five short values: [SegmentedControl](/en/ui/v2/forms-and-input/segmented-control).
- Text that may also be a new value, such as a brand: [Combobox](/en/ui/v2/forms-and-input/combobox). Several values people type, such as domains: [TagsInput](/en/ui/v2/forms-and-input/tags-input).
- A search in a filter or a popover, where the list is open all the time: [Lookup](/en/ui/v2/filter-sort-group/lookup). In a form it takes the room of ten rows, so use a select there.
- Actions behind a button: [Menu](/en/ui/v2/actions-and-menus/menu). A select chooses a value and never runs an action.

Give it a `placeholder` such as “Choose a customer” when nothing is chosen at first. With a search the placeholder is required and says what people search: “Search people”.

#### Choose from a search

```tsx
<Field label="Assignees">
  <Select
    multiple
    placeholder="Search people"
    noResults="Nobody found"
    value={people()}
    onChange={setPeople}
    known={task.assignees}
    load={async (query, { signal, limit }) => {
      const response = await api.people.$get({ query: { query, limit: String(limit) } }, { init: { signal } });
      const { people } = await response.json();
      return { items: people.map((person) => ({ value: person.id, label: person.name, meta: person.email, face: { avatar: person } })) };
    }}
  />
</Field>
```

- **A long list.** From 8 options on, the open list has a search at its top. An option with an empty value, such as “No priority”, does not count. The closed field stays the same, and the search is decided each time the list opens. On touch the keyboard comes up when someone taps the search. On phones the list opens in a sheet. The cells of an editable [Table](/en/ui/v2/lists-and-tables/table) do the same.
- **Another place for the search.** `search` makes the field itself the search. Choose it when each of several values should be a chip, such as tags. `search={false}` leaves the search out. Do that for a list that holds only the first page of something larger, because a search in it would miss the rest.
- **Where the options come from.** `search` with `options` searches a list the page already has. `load` asks the server. It gets the typed text, a `signal` that ends an older request, and a `limit`. Filter and limit on the server and never load all people.
- **A search, not a list.** With `load` a magnifier leads the field and nothing opens or loads before the first letter. A choice closes the list and empties the text; the placeholder stays behind the chips and says that people can add more. `minChars` waits for more than one letter, and a line asks for them. With `search` and `options` the field keeps the arrow of every select, and its list opens at once. Near the end of a dialog or a pane, either list opens above the field, so it never covers the buttons below.
- **A list that is there at once.** For a set people know, such as the members of one team or its tags, add `openOnFocus`. The list opens as soon as someone enters the field, by pointer or with Tab. With `load` the first page comes for the empty text, so answer an empty query too; the field shows an arrow instead of the magnifier, and with `multiple` the list stays open after a choice. Leave it out for a whole directory, where a first page helps nobody.
- **Names of chosen values.** Pass `known` with the names the page already has, so the server-rendered field shows them. `resolve` finds the names that are missing.
- **How many.** A search with `load` shows 8 matches, a list of `options` up to 50; `limit` changes both, up to 50. `load` is asked for one more, so the list can say that there are others.
- **One value.** `""` means none. Typing replaces the shown name; Escape or leaving the field puts it back. A field that is not `required` has a button that clears it.
- **Several.** Each value is a chip in the field. A chip whose option has a `color` stands on that colour, like a tag. Backspace in the empty text removes the last chip. A list of `options` stays open while people choose. The field grows downward, never wider.

#### Details

- **Value.** With `onChange` you hold the value; without it, the select keeps the choice itself. Values are strings. When the text and the value differ, pass `{ value, label }`.
- **Icons and faces.** An option takes an `icon`, a `color` or a `face` with an avatar or a mark. The list and the closed field show it before the words. If only some options have an icon, the others keep its place.
- **More words.** `description` is a quiet line under the label and `meta` a few quiet words at the end. The closed field shows only the label.
- **Several without a search.** With `multiple`, `value` and `onChange` use arrays and the list stays open while people choose. The field shows the chosen labels in the order of the options, on one line. A form gets one entry for each value.
- **Unavailable options.** Set `disabled` on the option and say why in the hint of the `Field`.
- **Keyboard.** Enter, Space and the arrow keys open the list. Typing the first letters jumps to an option. In a search, typing marks the first match and Enter takes it.
- **Long labels.** One chosen label wraps. An email address keeps its start and its domain and is shortened in the middle. A chip ends a long name with “…”.
- **Your own label.** `id` stays on the visible control while its list code loads, so a separate label can point at it. `DateInput` and `Choice` take an `id` as well.

<Props of="Select SelectOption" />

### Picker

Use `Picker` to change several values right where you read them. Its children show the current value on a button. Press it to search and toggle entries. Each change calls `onChange` immediately. The chips follow `value`, so you can decline a change or undo a failed save. Use `Select multiple` in a form and `Lookup` when the list should always be visible.

Choose the **Picker** state in [A form on its own page](#a-form-on-its-own-page) to try the team list.

Pass `options` for a list you already have. For a directory, pass the same `load`, `known`, `resolve` and `limit` as a searching Select. Opening calls `load("", { signal, limit })`. Return a limited first page even when the query is empty. A choice clears the search and keeps the list open. On phones the field and list open in a sheet.

Use the arrows to move, Enter to toggle, Backspace in the empty input to remove the last chip and Escape to return to the button.

<Props of="Picker" />

### Combobox

Use a combobox when the typed text is the value and suggestions help with it, such as a brand. To choose one or several entries of a known list, such as a customer among thousands, use a [Select](/en/ui/v2/forms-and-input/select) with `load`. For several values people type, use [TagsInput](/en/ui/v2/forms-and-input/tags-input).

Decide first what counts as a value:

- By default, any text does. The suggestions only help with the spelling, for example of a brand.
- With `allowCustom={false}`, people have to choose a suggestion. Text nobody chose goes back to the last chosen value.

`value` is the text in the field, not the ID of the item. Keep the ID in your own state.

#### Details

Store the ID when `onChange` brings an `item`, and remove it in `onClear`. While someone types, `onChange` has no `item`; the old choice is still valid then.

```tsx
const [text, setText] = createSignal(customer()?.label ?? "");

<Combobox
  label="Customer"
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

- **Search.** `load` gets the text, a `limit` and an abort `signal`, and returns the items in the order to show. Filter there or on the server and pass the `signal` to `fetch`. It runs 200 ms after the last key. `limit` is one more than the list shows. When that many come back, a line under the suggestions says that there are others. Loading, no match and a failure with “Try again” appear by themselves.
- **Keyboard.** The arrow keys mark a suggestion and Enter chooses it. Tab leaves the field without choosing. Escape closes the list; a second Escape brings back the last value. While a search runs, Enter never chooses a suggestion for an earlier text: it takes the typed text, or with `allowCustom={false}` it searches for that text at once, and the next Enter chooses. After a choice the old suggestions are gone, and ↓ searches for the chosen name. The same holds when the text goes back to its last value, or when your code sets another one while nobody types.
- **In a form.** The field sends its text. If the server needs the ID, add a hidden input for it. `required` on the `Field` only informs assistive technology here, so check for an empty value yourself before saving.
- **Without a frame.** `variant="plain"` removes the edge, for a surface that already has one.

<Props of="Combobox" />

### TagsInput

Use it for several short values in one field, such as labels, domains or the recipients of a message. People may type anything; `suggestions` only help. If they may only choose from fixed options, use a [Select](/en/ui/v2/forms-and-input/select) with `multiple` instead.

For email addresses, set `type="email"`. The field then splits a pasted list into addresses and checks each one.

#### Details

- **Keyboard.** Enter adds the typed text. The arrow keys mark a suggestion, and Enter then adds that one. Backspace in the empty field removes the last value.
- **Duplicates.** A value already in the field is not added again, whatever its upper and lower case.
- **Limit.** With `max`, the field takes no more values and says how many it left out. Email fields stop at 200 by default.
- **Form.** A form gets one entry for each value.

**Email addresses.** A comma, a semicolon or a paste ends an address; so do Enter and leaving the field. `Name <address>` is accepted and stays as typed in `value`, so take the address out before you compare or send. Text that is not an address stays in the field with an explanation, and the form is not sent until someone corrects it.

**Edit in place.** Pass `onDone` when the field opens inside a page and closes again. It shows a check button at the end. While there is text in the field, the button and Enter add it; in an empty field, they call `onDone`. Set `disabled` while you save. The typed text stays until its value appears in `value`, so after a failed save nobody has to type it again.

<Props of="TagsInput" />

### ImageInput

Use it for one small image, such as a profile picture or a logo. People choose a file, drop one on it or paste one. For several files or other kinds of files, use [FileDrop](/en/ui/v2/content/file-drop).

By default, the chosen file becomes a square picture of 512 px as a data URL, cut at the edges. Pass `transform` when you upload the file or want another size or shape.

#### Details

**Uploading.** `transform` gets the file and returns the address of the image. The button shows progress until it is done. If it throws, a fixed message asks for another image and the old one stays.

```tsx
<ImageInput
  value={logo()}
  onChange={setLogo}
  transform={async (file) => {
    const response = await fetch("/api/logo", { method: "PUT", body: file });
    if (!response.ok) throw new Error("Upload failed");
    return (await response.json()).url;
  }}
/>
```

**Value.** You always hold the value: `onChange` brings the new address, or `null` after removing. A form sends the address, never the file.

**Shape.** `round` only changes the preview. It does not cut the image.

<Props of="ImageInput" />

### SignatureInput

Use it when someone confirms something with their signature, such as a handover or a receipt. **Sign** opens the whole screen, so there is room to write on a phone too. **Done** puts the drawing into the form, and closing drops it.

A signature shows that somebody signed, not who. Check the person's identity separately if it matters.

#### Details

**Typed names.** People who cannot draw type their name instead. Set `allowTyped={false}` only when a rule asks for a drawing.

**Value.** You hold the value: `onChange` brings the new signature, or `null` after removing. `kind` says whether it was drawn or typed, and `svg` is the picture. Save the form yourself; the field saves nothing.

**On the server.** A form sends the value as JSON. Read it with `parseSignature`, which returns a clean copy that is safe to store and show, or `null` when it is empty or not valid.

```ts
import { parseSignature } from "@k2b/ui/v2";

const signature = parseSignature(form.get("signature"));
if (!signature) return c.json({ message: "Sign before you confirm." }, 400);
```

**As a bitmap.** `signatureToPng(value, { background: "#ffffff" })` makes a PNG in the browser, for a PDF or a service that takes no SVG.

<Props of="SignatureInput" />

### QrScanner

Use it when people have a code in front of them, such as a ticket or a label on a shelf. Always keep another way beside it, such as a field for the number: the camera can be blocked, busy or missing.

Show the scanner only after somebody presses a button, because the browser asks for the camera as soon as it appears. Take it out of the page to turn the camera off.

#### Details

**Accepting a code.** `onResult` gets the text of the code. Return `true` to accept it, which turns the camera off, or `false` to keep looking. After `false`, say what was wrong in `error`: it takes the place of the instructions while the camera keeps running. Anyone can print a code, so check its format here and what it allows on the server.

**When the camera does not start.** `onError` says why: `denied`, `no-camera`, `in-use` or `unavailable`. Hide the scanner and tell people what they can do now.

**When people leave.** `onStop` runs when the page goes into the background. Hide the scanner there too, and let people start it again.

**Where it works.** Browsers allow the camera only over HTTPS and on `localhost`. If your server sends a `Permissions-Policy` header, it has to allow `camera=(self)`.

<Props of="QrScanner" />

### Slider

Use a slider when people try out a value and see the result at once, such as an opacity, a zoom or a volume. When they know the number they want, use a [Number input](/en/ui/v2/forms-and-input/number-input).

`onChange` runs on every step while people drag. Use it for the preview, and save in `onCommit`, which runs once at the end.

#### Details

- **Range.** It goes from 0 to 100 in steps of 1 unless you set `min`, `max` and `step`.
- **Fill.** The track is filled from its start to the thumb. When 0 lies between `min` and `max`, such as -100 to 100, it is filled from 0 instead: to one side for a negative number, to the other for a positive one, and not at all at 0.
- **Unit.** `unit` stands after the number, such as `px`. For percentages of a value from 0 to 1, pass `format={{ style: "percent" }}`.
- **Back to the default.** With `resetValue`, a double-click on the slider returns to that number and runs `onChange` and `onCommit`. Nobody sees this, so mention it in the hint.
- **Keyboard.** The arrow keys move one step, Home and End go to the ends of the range.

<Props of="Slider" />

### ColorInput

Decide first how free the choice is:

- **Any colour**, such as the brand colour of a company: the default. Add `swatches` as a shortcut.
- **One of a few**, such as the colour of a project: `custom={false}` with `swatches`. This is the safer choice when the colour has to match others in your app.
- **Any colour in little space**, such as a narrow side panel: `compact`. In a toolbar or a table cell, `button` shows the colour as one round button instead.

Without `swatches`, the field shows the colour and its code. With them, it shows the row of swatches, and the palette button at its end opens the picker. The picker has a colour wheel, the code, and the numbers for RGB or HSL. In browsers that can pick a colour from the screen, it has a button for that too.

The value is always a code such as `#2563eb`.

#### Details

**Names.** Give each swatch a name with `{ value, label }`; it becomes the tooltip and is read aloud. The tones in `dataColorTones` have names already, such as “Emerald”, and appear lighter on a dark page.

**No colour.** With `none`, the first swatch means “no colour”. The value is then an empty string. The wheel starts at blue in that case, so the first press on it gives a colour people can see.

**Opacity.** With `opacity`, the picker sets how much of the background shows through. Below 100 %, the value has eight digits, such as `#2563eb80`. A swatch changes the colour and keeps the opacity. With `custom={false}` there is no control for the opacity.

**Gradient.** With `onGradientChange`, people can switch from one colour to two. `value` stays the first colour. `gradient` holds the second one and the direction in degrees, as in CSS: 0 points up and 90 to the right. It is `undefined` while there is one colour.

```tsx
<ColorInput
  value={fill()}
  onChange={setFill}
  gradient={gradient()}
  onGradientChange={setGradient}
  onCommit={save}
/>
```

Some changes touch both colours, such as swapping them. Then `onChange` and `onGradientChange` both run, and `onCommit` runs once. A form sends the first colour only.

With `custom={false}`, both colours are `swatches`. Use `button` then, because a row without a picker has no place to switch to two colours.

**Round button.** `button="dot"` is a full circle. `button="ring"` is for the colour of a line, beside the button for a fill. Name it with `label`, or put a short word beside it as its content. Any swatches move into the picker.

**Readable text.** People choose light yellow too. A `Chip` with `tag` keeps its words readable on any colour. For a box of your own, `boxTones(color, gradient)` returns a soft background and a colour for the title, for light and dark pages, with a contrast of at least 4.5 to 1.

**Preview.** `preview` stands before the swatches and shows what the colour is for, such as a `Mark` in the chosen colour. It works together with `custom={false}`.

**Saving.** `onChange` runs all the time while people drag in the picker. Save in `onCommit`, which runs once at the end of a drag, or when people let go of an arrow key they held. With one step to undo per `onCommit`, one drag is one step. Escape during a drag, or while an arrow key is held, brings the old colour back and saves nothing. Pass the new colour back as `value` in the same step, because until then the control shows and uses the `value` it has.

**Typing.** The code field takes any CSS colour, such as `teal` or `rgb(0 128 128)`, and turns it into a code on Enter or on leaving the field. Text that is no colour stays in the field with the reason below it, and the value keeps the last colour. Put the input in a `Field`, which shows that reason. Without one, the browser says it in its own message.

**Keyboard.** The arrow keys move every handle by 1. With Shift they move it by 10, and the direction by 15. The direction of a gradient catches every 45 degrees with the pointer, and the arrow keys reach every degree between.

**Where the picker opens.** It finds its own place, and you set nothing for it. It opens in a panel at the field. In a `Popover`, or its sheet on the phone, it takes the place of the content instead. An arrow or Escape leads back, and only the next Escape closes the `Popover`. The content waits meanwhile, so nothing people typed is lost.

<Props of="ColorInput" />

### IconInput

Use it when people give something an icon of its own, such as a project or a folder. It suggests 338 icons in groups, and the search finds every other icon of the font too. If only a few icons make sense, pass your own `options`. In a panel of your own use an [IconPicker](/en/ui/v2/forms-and-input/icon-picker).

The value is a full class such as `ti ti-book`, but `Icon` and most other components expect only `book`. Remove the prefix `ti ti-` before you pass it on.

#### Details

- **Own icons.** An option has a `value`, a `label` and an `icon`. You get back exactly its `value`, so it can be a word of your app such as `meeting`. The groups disappear.
- **No icon.** People can clear the choice, and `onChange` then gets `null`. Set `clearable={false}` when there must always be one.
- **Search.** German and English words find a suggestion in both languages, and an exact name in either language puts its icon first. Below the suggestions stand up to 100 other icons whose English name matches, with the number of all matches.
- **All icons.** The button below the suggestions opens the whole list in the same window. Escape and the arrow lead back, and the search stays.
- **Recently used.** Pass `recent` with the classes a person chose last, the newest first. They stand in one line above the suggestions. Your app stores them.
- **A stored icon** that the font no longer has keeps its value until someone chooses another one.
- **Loading.** The names of all icons load when a person opens a picker for the first time. If that fails, the suggestions keep working and the person can try again.
- **Check on the server.** `isIconName` from `@k2b/ui/icon-names` says whether an icon exists. It takes the bare name, such as `book`, and loads nothing of a browser.
- **Phone.** The picker opens as a sheet from the bottom.
- **In a `Popover`** no second window opens. The picker takes the place of the content, as that of a [`ColorInput`](/en/ui/v2/forms-and-input/color-input) does, with as many columns as fit.

<Props of="IconInput" />

### IconPicker

Use it to choose an icon in a panel you already have, such as a tab beside an [EmojiPicker](/en/ui/v2/content/emoji-picker). In a form or a settings row use an [IconInput](/en/ui/v2/forms-and-input/icon-input), which opens the same picker from a field.

`onPick` gets the full class, such as `ti ti-book`. The picker does not close your panel and does not store anything, so do both there.

#### Details

- **Width.** It fills its container and shows as many icons side by side as fit. Give it at least 320 px, which is enough for four.
- **Height.** In a container that is a flex column with a limited height, the list gets shorter and the other parts stay whole.
- **All icons** open in the place of the picker, and its size stays the same.
- **Escape** first leads back from all icons, then clears the search. Only the next Escape reaches your panel.
- **Focus.** The picker does not take the focus by itself. Move it to the search field when your panel opens.
- **Recently used.** `recent` works as in an `IconInput`.

<Props of="IconPicker" />

### CodeInput

Use it for a short code of a known length that people copy from a message or another device. To show such a code, use [CodeFigure](/en/ui/v2/content/code-figure). To write source code or a query, use [CodeField](/en/ui/v2/forms-and-input/code-field).

Check the code in `onComplete`. It runs once the last box is filled, so the form needs no extra button.

#### Details

- **One input.** The boxes are only drawn. Underneath is a single text field, so people can paste the whole code and `value` is one string.
- **Characters.** It takes digits only and shows the number keyboard on a phone. Set `characters="alphanumeric"` when the code has letters.
- **Autofill.** A phone offers the code from a message. For a code shown on another device, set `autocomplete="off"`.
- **Wrong code.** Set `error` on the `Field`, and clear it in `onInput` as soon as someone types again.

<Props of="CodeInput" />

### CodeField

Use it when people write a query, a formula or a piece of code. To show code nobody edits, use [Code](/en/ui/v2/content/code). For ordinary text, use a [Textarea](/en/ui/v2/forms-and-input/textarea).

The field knows no programming language. Your app splits each line in `line` and wraps its words in `CodeField.Token`. Return exactly the text you were given: a missing or extra character moves the colours away from the letters below them.

#### Details

**Colours and mistakes.** A token's `kind` sets its colour and `mistake` draws a wavy line under it. `line` runs for one line at a time and gets the index from 0, while `markedLine` counts from 1. The message itself is the `error` of the `Field`.

**Keyboard.** Tab types two spaces, or what `tabInserts` says. Escape and then Tab leaves the field; say so in the hint. `onKeyDown` gets every key first, for example Ctrl + Enter to run a query. Call `preventDefault` to keep a key from the field.

**Size.** The field grows with its text from `rows` to `maxRows` lines, then scrolls. Below 1024 px, long lines wrap instead of scrolling sideways. Use `plain` where the editor fills a pane that already has lines around it.

**Suggestions.** Open them with `popup` at a position in the text and fill it with `CodeField.Option`. The focus stays in the field, so move through the options in `onKeyDown` and name the marked one in `popup.active`. Insert the choice with `replace` from the `ref`: people can undo it, which is not possible after you set `value`.

```tsx
let field: CodeFieldHandle | undefined;
const choose = (word: string) => {
  // `start` is where the typed word begins, `typed` what is there so far.
  field?.replace(start(), start() + typed().length, word);
  setOpen(false);
};
```

The [query console](/en/ui/v2/screens/code-field) shows the whole pattern. Skip suggestions while `onInput` reports `composing`: a Japanese or Chinese character is then still being typed.

**Positions.** `onInput`, `setSelection`, `replace` and `popup.at` count characters from the start of the text, with every line end as one `\n`. `onCaret` gives a line and a column, both from 1.

<Example recipe="code-field" height="520" default="Query" />

<Props of="CodeField CodeField.Token CodeField.Option CodeFieldPopup CodeFieldHandle CodeFieldInput CodeFieldCaret" />

### DateInput

Use it for one day, such as a due date. People type the date in the order of their language or pick it from the calendar.

- A day with a time: [DateTimeInput](/en/ui/v2/forms-and-input/date-time-input).
- A period, such as this month: [PeriodPicker](/en/ui/v2/filter-sort-group/period-picker).

You pass and get a date as `2026-12-15`, whatever the page shows.

#### Details

- **Typing.** `15/12/2026`, `15.12.`, `today`, `Wed` and `+3` all work. The text becomes a date on Enter or on leaving the field, and only then `onInput` runs. An emptied field brings an empty string.
- **Text that is no date.** It marks the field and stops a `<form>` from being sent. `onInput` does not run, so your state still holds the last date. `onValidityChange` tells you: `false` for such text, and `true` once the field is right again.
- **Today.** Pass the time zone of the person as `timeZone`. Without it, “today” is the day in UTC, which is wrong for some hours around midnight.
- **Limits.** The field has no earliest or latest day. Check the date yourself and set `error` on the `Field`.
- **Locked.** There is no `disabled`. Put the field in a `<fieldset disabled>`.
- **Keyboard.** Alt + Down opens the calendar.

**A save button outside a `<form>`.** Put `createTypedFields` around the fields and call `check` first in your handler. Without it the button saves the last date without a word.

```tsx
const typed = createTypedFields();
const [due, setDue] = createSignal(order.due);

const save = async () => {
  if (!typed.check()) return;
  await api.orders.update({ due: due() });
};

<typed.Fields>
  <Field label="Due date">
    <DateInput value={due()} onInput={setDue} />
  </Field>
</typed.Fields>
<Button variant="primary" onClick={save}>Save</Button>
```

`check` returns `false` while a field refuses its text. Each such field then says why in its `Field`, and the first one takes the focus. One `createTypedFields` covers all dates and times that the button saves, at any depth. It also reads a date that is still being typed, so a shortcut that saves works too. Keep the button enabled.

An empty field is right, also a `required` one, so check for `""` as well. For a button that opens something at once and saves nothing, `onValidityChange` is enough.

**A page that asks before leaving.** Text that the field refused, or that someone is still typing, is not in your state. An [UnsavedBar](/en/ui/v2/forms-and-input/unsaved-bar) that counts only the state stays away, and leaving the page loses the text without a word. `pending` says whether such text is there. Count it as a change, and call `reset` of each field's `ref` when people discard:

```tsx
const typed = createTypedFields();
const draft = createDraft({ name: order.name, due: order.due });
let due: TypedFieldHandle | undefined;

const count = () => draft.changes() + (typed.pending("due") && !draft.changed("due") ? 1 : 0);
const discard = () => {
  draft.discard();
  due?.reset();
};

<typed.Fields name="due">
  <Field label="Due date">
    <DateInput ref={(handle) => (due = handle)} value={draft.value().due} onInput={(value) => draft.set("due", value)} />
  </Field>
</typed.Fields>
<UnsavedBar changes={{ count: count(), discard, save }} />
```

`save` still calls `check` first. The `name` of `Fields` lets `pending` speak of one field, so a field whose value changed too counts once. Without a name, `pending()` speaks of all of them.

**A button that sets the date.** A new `value` replaces what stands in the field, also text that is no date. The field cannot see that you set the date it already had, so the refused text would stay. Call `reset` of its `ref` there. [Presets](/en/ui/v2/forms-and-input/presets) do this by themselves.

```tsx
let field: TypedFieldHandle | undefined;

const discard = () => {
  setDue(order.due);
  field?.reset();
};

<Field label="Due date">
  <DateInput ref={field} value={due()} onInput={setDue} />
</Field>
<Button onClick={discard}>Discard</Button>
```

<Props of="DateInput TypedFieldHandle TypedFields" />

### TimeInput

Use it for a time of day, such as an opening hour. For a day and a time together, use a [DateTimeInput](/en/ui/v2/forms-and-input/date-time-input). For a duration, such as 90 minutes, use a [Number input](/en/ui/v2/forms-and-input/number-input).

You pass and get the time as `09:30` on the 24-hour clock. The field shows it as the language of the page writes it, for example `9:30 AM`.

#### Details

- **Typing.** `9`, `930`, `9:30` and `2:30 pm` all work. The text becomes a time on Enter or on leaving the field, and only then `onInput` runs. An emptied field brings an empty string.
- **Text that is no time.** It marks the field and stops a `<form>` from being sent. `onInput` does not run, so your state still holds the last time. A save button outside a `<form>` asks with `createTypedFields`, and `reset` of the `ref` brings the last time back, as in a [DateInput](/en/ui/v2/forms-and-input/date-input).
- **Up and Down.** They move the time to the next quarter of an hour. Change that with `step`. It does not limit what people can type.
- **Midnight at the end.** Set `dayEnd` on the end of a span, such as closing time. `24:00` is then allowed and means the end of the day; without it, the last time is `23:59`.

<Props of="TimeInput" />

### DateTimeInput

Use it when a day and a time belong together, such as the start of a meeting. It is a [DateInput](/en/ui/v2/forms-and-input/date-input) and a [TimeInput](/en/ui/v2/forms-and-input/time-input) under one label, and both take the same kinds of text.

The value, such as `2026-12-15T09:30`, has no time zone. Store the zone with it, or convert it on the server with the zone of the person.

#### Details

- **One part missing.** A day without a time is not saved, and neither is a time without a day. `check` of `createTypedFields` returns `false`, and a `<form>` is not sent. The field then asks for the other part, such as “Enter a time too.”, and the empty part takes the focus. Nothing is marked before that, and the field never fills in a time by itself. Until both parts are there, `onInput` passes an empty string.
- **Both parts empty.** The value is an empty string too. It means “no date” and is saved.
- **Text that is no day or no time.** It is refused as in a [DateInput](/en/ui/v2/forms-and-input/date-input), and the field names it before a missing part. A button that sets the value calls `reset` of the `ref`, also to clear the field while a part is missing.
- **Without `check`.** `onValidityChange` only speaks about refused text. For a missing part you get the same empty string as for an emptied field, so ask with `createTypedFields` before you save.
- **Unsaved changes.** A day without a time is a change that your state does not hold. A page that asks before leaving counts it with `pending`, as in a [DateInput](/en/ui/v2/forms-and-input/date-input).
- **A day without a time.** For a deadline set `timeOptional`. A day alone is then a value too, such as `2026-12-15`, and the empty time says “Time”. A time typed first takes today, and without its day the time goes too.
- **Required.** `required` on the `Field` has no effect here. After `check`, look for the empty string and set `error`.
- **Today.** `timeZone` only decides which day “today” is. It does not convert the value.
- **Locked.** There is no `disabled`. Put the field in a `<fieldset disabled>`.
- **A span.** Use two fields, “Starts” and “Ends”, and check the order yourself.

<Props of="DateTimeInput" />

### Presets

Use it to put the three to five most usual values under a control, such as “Today” and “Tomorrow” under a due date or “30 min” and “1 h” under a duration. One press fills the control. Any other value is typed there as before.

- A fixed set where nothing else can be typed: [Choice](/en/ui/v2/forms-and-input/choice) with `inline`, or a [SegmentedControl](/en/ui/v2/forms-and-input/segmented-control).
- Text people start from and then complete: a [Combobox](/en/ui/v2/forms-and-input/combobox).

Put it inside the `Field`, around its one control. The hint or the error of the field stands under the quick values.

#### Details

- **Value.** You hold the value of the control. Set it in `onPick`, and pass it as `value`, so the quick value it matches stays marked. When people type something else, no button is marked.
- **Refused text.** A press replaces text that the date or time field refused, even when it sets the value you already hold. Write the field as the child of `Presets`; one that you create before and pass in as a variable does not hear the press.
- **Part of a value.** `value` may be a part of what the control holds. Under a date with a time pass only the day, and keep the time when someone picks another day.
- **Name.** `label` names the row for assistive technology, such as “Duration”. It is not visible.
- **Words.** Keep them short. The row wraps when it does not fit.

<Props of="Presets" />

### DatePicker

This is only the calendar. Use it inside a [Popover](/en/ui/v2/dialogs-and-overlays/popover) of your own, for example behind a “Snooze” button. In a form, use a [DateInput](/en/ui/v2/forms-and-input/date-input), which brings the calendar with it.

Close the popover yourself in `onPick`, and set `autoFocus` so the keyboard starts at the chosen day.

#### Details

- **With a time.** With `time`, pressing a day only selects it. `onPick` runs after “Apply” or Enter in the time and brings both, such as `2026-12-15T09:30`. `defaultTime` is the time a new choice starts with.
- **Limits.** Days before `min` and after `max` cannot be picked. An old `value` outside them still shows.
- **The next weeks.** `view="weeks"` shows six weeks from `min` instead of a month. Use it for something soon, so that people do not look at days that are over.
- **Time zone.** Pass the time zone of the person as `timeZone`, on the server too. Otherwise the marked “today” can differ between the first page and the browser.
- **Clearing and errors.** `onClear` adds a “Clear” button. `error` shows below the calendar why a day did not work.
- **Keyboard.** The arrow keys move by day and week, Page Up and Page Down by month, and Enter or Space picks.

<Props of="DatePicker" />

### Check

Use a check for one thing people turn on or off and then save with the form. If the change takes effect at once, use a [Switch](/en/ui/v2/forms-and-input/switch). For several options that belong together, use a [Choice](/en/ui/v2/forms-and-input/choice) with `multiple`.

Write the label so that a tick means yes: “Send me a copy”, not “Do not send a copy”. The label names the check, so it needs no `Field`. Add one without a `label` only for an error, such as a consent that is missing.

#### Details

- **State.** With `onChange`, the box shows what you pass as `checked`. If you do not change it, the box stays as it was, so you can ask for confirmation first. Without `onChange`, the box keeps its own state.
- **Some of a group.** `checked="mixed"` is for a box above a list when only some entries are ticked. The next click ticks it.
- **Without visible words.** In a table or a settings row, set `labelHidden`. The label still names the box for assistive technology.

<Props of="Check" />

### Choice

Use a choice when people should see and compare all options, usually two to four. The label of the `Field` is the question.

- One or two words per option: [SegmentedControl](/en/ui/v2/forms-and-input/segmented-control) takes less room.
- More options, or options from data: [Select](/en/ui/v2/forms-and-input/select).
- A single yes or no: [Check](/en/ui/v2/forms-and-input/check).

`multiple` turns the options into boxes and lets people choose several. Add `inline` for a row of short chips, one to choose or several, such as the days of a week.

#### Details

- **Name.** `name` is required here and the `name` of the `Field` is not used. Give each choice on a page its own name; otherwise the browser treats two of them as one group.
- **Several.** `value` and `onChange` use arrays, in the order of the options. A form gets one entry for each value. With `required` on the `Field`, at least one has to be chosen.
- **Short words.** In a row of chips, `short` is what people see (“Mon”) and `label` what assistive technology reads (“Monday”).
- **A full line.** `wide` keeps the chips on one line and makes them all as wide as each other. Use it for the seven days of a week, not for words of different length.
- **Options that show more.** An option with an `end`, an `unavailable` or stronger words is a `ChoiceDetailedOption`. `options` takes it next to plain ones, as points, as boxes and with `cards`.
- **An amount at the end.** `end` holds one short text that people compare, and a quiet line below it. Its figures have equal width, so the amounts line up. As soon as one option of the group has no room for it beside its words, it stands below the words in every option. The width of the column decides, not the window. Cards stand beside each other only where one card has room for every amount on one line. Otherwise there is one card in each row.
- **A quiet line.** `meta` stands under the words, as text. If people should notice something in it, pass an object (a `ChoiceLine` is either): `strong` leads the line with stronger words and says what is different, `text` is the rest, and `icon` supports it. Screen readers do not hear the icon. Put what a label beside the words would say into this line, such as “Pickup” in the place of the address. If the line can change while the choice stands there, pass the other line as `reserve`, and the option keeps the height of the longer one.
- **One option that is not possible.** `unavailable` holds the reason, which stands below the words and the amount, over the full width of the option. There is no lock without a reason. Nobody can choose the option by pointer, touch, or keyboard. The arrow keys go to the next open one. A page can also answer a press this way: it keeps its `value` and locks the pressed option, and a form sends the option that still shows as chosen. To lock the whole choice, use `disabled`.
- **A chosen option that is not possible any more.** It still shows as chosen, and `onChange` is not called. `value` keeps what the page gave it. With `multiple`, the arrays of `onChange` still hold it until the page takes it out. A form does not send it, so the server receives nothing for it: treat a missing entry as “unchanged”, not as “removed”. `required` counts it as an answer. If every option is locked, `required` does not hold up the form. While the whole choice is disabled, a locked option is dimmed like the others.
- **Not in chips.** `inline` has no room for `end`, a stronger line or a reason, so the types refuse them there. A card with a `picture` takes no `end` either: a picture explains what kinds of things there are, and an amount compares things of one kind.

```tsx
<Choice
  name="invoice"
  value={invoice()}
  onChange={setInvoice}
  options={[
    { value: "118", label: "Invoice 118", end: { text: "€64.90 → €84.90", meta: "2 → 3 articles" }, meta: "14 Linden Road" },
    {
      value: "121",
      label: "Invoice 121",
      end: { text: "€12.00 → €32.00", meta: "1 → 2 articles" },
      meta: { icon: "map-pin", strong: "Different address:", text: "3 Harbour Street" },
    },
    { value: "130", label: "Invoice 130", end: { text: "€44.00" }, unavailable: "Created outside the application." },
  ]}
/>
```

- **Cards.** `cards` shows two tiles beside each other, three where they have the room, such as in a `wide` dialog, and one per row below 1024 px. Each can have a `mark` and a line in `meta`. For a layout of your own, use one [TileButton](/en/ui/v2/actions-and-menus/tile-button) with `type="radio"` per option.
- **Cards with a picture.** Give every option a `picture` when people have to understand the difference before they choose, such as who sees something or which way data goes. Draw it from the shapes of [Picture](/en/ui/v2/forms-and-input/picture). Screen readers do not hear it, so the words say the same. In a dialog with `wide`, two or three cards stand beside each other and four in two rows. On a phone they stand below each other.

<Props of="Choice ChoiceDetailedOption ChoiceEnd" />

### Picture

Use these shapes to draw the picture above an option of a [Choice](/en/ui/v2/forms-and-input/choice) with `cards`, or above the words of a [TileButton](/en/ui/v2/actions-and-menus/tile-button). Write them one after the other; they bring their size, their place and their colors, also in dark mode. They need no CSS.

All pictures of one question show the same scene, and only the difference changes. Use at most three things and one color for what changes. Leave out words and decoration, and show only what the feature does today.

#### Shapes

- **Who takes part.** `Picture.Sign` is a system, an app or a feature. Without a `color` it is a system outside; `color="var(--k2-app)"` is this app. A `corner` holds a small shape. `Picture.Faces` shows `people`, or two unknown people without them. `Picture.House` holds what stays with you.
- **What happens between them.** `Picture.Arrow` starts at the side that takes the first step (`from`) and can carry a shape. `Picture.Gap` is empty room, or a dotted line when one reaches the other.
- **What it is about.** `Picture.Value` is a measured value, `Picture.Sheet` a document, `Picture.Lines` some writing. `Picture.Bubble` is a conversation with its contents. `Picture.Seal` is a small round symbol for a corner, such as a clock or a shield.
- **Several of a kind.** `Picture.Row` keeps signs, days or files close together. `Picture.Day` is one day of a series: `this` is the one a person took hold of, `included` changes with it. `Picture.File` stays as it is, is `new` or is `replaced`.
- **Where it appears.** `Picture.Page` shows a window or a banner on a page, `Picture.Phone` a page on a phone, `Picture.Monitor` a display on a wall. `Picture.View` is a list, a board, a calendar or a table.

<Props of="Picture.Sign Picture.Arrow Picture.Gap Picture.Faces Picture.Seal Picture.Page Picture.Day Picture.File Picture.View" />

### SegmentedControl

Use it to choose one of two to five short values, such as a file format, a unit or a size. It sets a value and never switches between views; that is what [Tabs](/en/ui/v2/frame/tabs) are for.

- Options that need more than a word or two: [Choice](/en/ui/v2/forms-and-input/choice).
- More than five values: [Select](/en/ui/v2/forms-and-input/select).

In a toolbar without a `Field`, name it with `label` and set `compact`.

#### Details

- **Keyboard.** It is one stop for the Tab key. The arrow keys move and choose at once, so `onChange` must not start anything slow or final.
- **Icons.** With `iconOnly`, the `label` of an option remains its name and its tooltip.
- **Long words.** An option too long for its place ends with "…", and its tooltip shows it in full. Prefer short words: a phone shows no tooltip. If a value is still cut at 390 px, in any language, use [Select](/en/ui/v2/forms-and-input/select).
- **Height.** It is as high as the button and the field beside it: 36 px, with `compact` 32 px, and 44 px on the phone. In a bar it keeps the height of the bar. Every option takes a finger on at least 44 × 44 px.
- **In the address.** When the choice decides what the page shows, give every option an `href`. The options then are links, and reload and back keep the choice. Set `value` from the address. This works only if all options have one.

<Props of="SegmentedControl" />

### Rating

Use it to ask how people liked something, with the question as the `label` of the [Field](/en/ui/v2/forms-and-input/field). For a priority or a quality level, use a [Choice](/en/ui/v2/forms-and-input/choice) with words, because stars always mean “how good”.

Set `readOnly` to show a rating instead: small stars in a line, without a `Field`. An average such as 4.2 fills part of a star.

#### Details

- **Not rated yet.** Leave `value` out. With `required` on the `Field`, the form is not sent without a star.
- **Changing it.** People can choose another star, but not go back to none. If a rating is optional, offer a way to remove it.
- **Keyboard.** It is one stop for the Tab key. The arrow keys move and choose at once.

<Props of="Rating" />

### DangerZone

Use it at the end of a settings page for actions nobody can undo, such as deleting a project or transferring it to someone else. An action people can undo belongs in a [Menu](/en/ui/v2/actions-and-menus/menu), with “Undo” in the message afterwards.

- Say in `text` what will be lost, with numbers if you have them, and that it cannot be undone.
- The zone does not ask before it acts. Open a [Dialog.confirm](/en/ui/v2/dialogs-and-overlays/dialog-confirm) in `onClick`.

#### Details

`action` takes `busy` while the action runs. With `disabled`, give a `reason`, so people learn who can do it or what is missing.

<Props of="DangerZone DangerItem" />

## Not in v2 yet

- `DateInput` takes no `disabled`.
- An image cropper: `ImageInput` makes a square picture of the chosen file, or what its `transform` returns.
- A template editor with a preview: until it ships, a field shows the v1 `TemplateEditor` in a `Dialog`.

Until they ship, use the nearest part and write `// k2b-ui gap: …` at that place.

## Do and don't

### Do

- Put every control in a `Field`; give it a `label` unless the control names itself. Use `Field.Row` for fields side by side, which stack on the phone, and one `Field.Beside` for the fields of a short form in a dialog, so their controls start on one edge.
- Put an error at its field, and a conflict in a `Notice` that names the action.
- End a form with a page of its own in its pane's `foot`: "Cancel", then the save. Mark the foot with the page's main action `footFixed`, so it stays in reach on the phone. A short form whose save stays in reach on the phone may end in a plain `Bar` right after the fields instead; as the pane's last part it draws no line below. A bar or a section right before a pane's `foot` keeps its line where the foot shows: the foot counts as what follows, a floating bar does not, and a `footPhoneOnly` foot counts only on the phone.
- Show `busy` while saving, and `disabled` while saving cannot work.

### Don't

- Write a red line of your own under the form, or set a label column of your own with CSS or a media query; `Field.Beside` switches by its own width.
- Mark required fields with a star; mark the optional ones.
- Use a second primary button on the same form.
- Confirm a form with `Workspace primary`.

## Next

[Lists and tables](/en/ui/v2/lists-and-tables)
