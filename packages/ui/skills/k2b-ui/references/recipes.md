# Recipes

## Choose a pattern

| Task | Start with |
| --- | --- |
| Navigation, list and open detail | `frame`, `list-detail`, `detail-sheet` |
| A record, related work or history | `record`, `record-groups`, `record-scroll` |
| Search, paging or inline edits | `filtered-table`, `article-table`, `receipt-table`, `editable-table` |
| A form, confirmation or settings | `form`, `dialogs`, `settings-page` |
| Reading, messages or previews | `content`, `conversations`, `files` |
| Loading, empty results, no matches or a failed read | `states`, `illustrated-states` |

Pick the closest composition. Consult its section, TSX and picture as needed.
With no matches, keep the controls. Centre `search` or `filter` above one
sentence with an underlined action. Remove the empty preview and divider.
Only shared controls draw a quiet line. See [states](primitives.md#states).
Add only what answers the brief. Follow [mockups](mockups.md#from-brief-to-approved-screen)
for a new or rebuilt screen.

## Using the examples

Use the recipes and tools shipped with the installed version of `@k2b/ui`.
Each TSX file in `recipes/` exports a screen with sample data. Optional `states`
show other conditions. Examples that import `./address` share `recipes/address.ts`.
It uses `@k2b/ssr/nav` for local data. Pass the request query as `address`.
A `{ render, press }` state lists the controls that
open an overlay. Wire sample actions to real operations. Follow
[data](data.md) for recovery.

The pictures in `images/` show the default export in light mode. From the
Cloud repository run `bun packages/ui/scripts/v2-preview.ts <screen.tsx> --png <dir>`
to draw them at 1440 and 390 px.

## calendar.tsx — appointments

![Calendar at 1440 px](../images/calendar-1440.png)
![Calendar at 390 px](../images/calendar-390.png)

A `Pane` with a controlled `Calendar`. The app places a delivery filter in
`toolbar` and shows the chosen day or appointment in the head. One day
has more appointments than fit in a day. Narrow the pane for the agenda,
or move to the next month for an empty month.

## frame.tsx: the frame of an app

![frame at 1440 px](../images/frame-1440.png)
![frame at 390 px](../images/frame-390.png)

`Workspace` with `detail` and the default empty detail. A `Nav` with two groups
(a group `action`, a `dot`, a folding "More", a `foot`) and creating as
its `primary` ("New order", the "+" beside the app's name, mirrored as
`Workspace primary` for the phone); a head `Bar` with `Tabs` (a menu tab
"More"); a list `Pane` with `width` and `scrollKey`. Mark delays on their rows.
The open entry uses `Pane detail` with `back`, a head `Bar`
and a status `Bar` with `Inline` chips.

- The address selects the record. With no selection, omit the detail pane.
  The workspace reserves its place and shows the shared state.
- In a narrow window the sidebar becomes a drawer behind a button in the head; on
  the phone the open entry is the page and `back` is its one way back.
- States: `closed`, `empty`, `loading`, `failed`.

## tree.tsx: folders as a tree

![folders as a tree at 1440 px](../images/tree-1440.png)
![folders as a tree at 390 px](../images/tree-390.png)

`Nav` with a plain group ("Recent", "Favourites") and a group with `tree`
(folders; "Website" is `current`, so the way to it is open; "Archive" and
"Texts" are `branch` and load on the first open; "Customers" has `more`).
Put Upload in `Nav primary`. Show the contents in a `Pane` with a
`Table` with `tree`. Mark the open file `current` so its folder starts open.

- For drag operations follow [the board interaction](primitives.md#board).
- Give the loaded nodes down to the open place; the rest loads through
  `load` and `loadMore` when a person opens it. Never load the whole tree.
- On the phone the sidebar is a drawer with the same tree, and the table
  shows its top level; a folder opens as its own page.

## list-keys.tsx: a list the keyboard walks

![a category picker at 1440 px](../images/list-keys-1440.png)
![a category picker at 390 px](../images/list-keys-390.png)

A `List` with `selection` (`createCollectionSelection`, one choice) and
`onExpandedChange` holds categories in three levels: each `Row` has its
`value`, its `level` and, when it opens a level, `expanded`; a quiet `meta`
counts its articles. The chosen category opens beside it in a `Pane detail`
with `Facts` and the picker's one deed ("Apply").

- One stop of the Tab key per list; the arrows move the choice, a row's
  arrow or → and ← open and close a level. Rows hold no controls of their
  own.
- The column's `StatusRow` names those keys with `shortcuts` ("↑ ↓
  Move", "→ ← Expand and collapse"): keycaps from `menuKeys` and a quiet
  word, at the row's end. A touch screen does not show them. Name only keys
  the list really has.
- Keep the open levels and the choice in the address, so reload and back
  show them again.
- States: `none` (nothing chosen, all levels closed), `deep` (a category on
  the third level).

## conversations.tsx: conversations in the sidebar and a chat thread

![conversations in the sidebar at 1440 px](../images/conversations-1440.png)
![an open conversation at 390 px](../images/conversations-390.png)

`Nav` with the app's name and `primary` ("New chat", an icon button at the
end of the name's row), `search` under it,
a plain group with the filters ("Unread", "For you",
"Browse channels"), its `list` (the conversations as a `List` of
two-line `Row`s; the open one is `current`) with `phone: "page"`, and
"Archive" at the foot; the open conversation is the `Pane detail` beside
it, with its way back. Two columns: no list pane of its own, no head bar.

Screen brief: people coordinating a delivery read the latest message,
distinguish team notes from replies, then answer. The eye follows the open
person → newest entry → composer; no invented count or trend. At 390 px
only the open thread shows, at 1024 the list becomes the sidebar page/drawer,
at 1440 the sidebar and thread stand beside each other; 1920 keeps bubbles
at their reading measure. The open conversation carries identity in its
head; outgoing bubbles use the app tint, notes their own note tone.

The thread is a bounded `Canvas height="fill"` drawing: `Avatar` and `Text`
in incoming/outgoing bubbles, quiet event rows ("Support took over"), a
day divider, and a `Notice tone="note"` in chronological place, explicitly
labelled internal with who and when. A composer slot stays below the
scrolling history; the demo uses a full-width `Input multiline rows={1}`
with an accessible label/placeholder and a bottom-aligned `Button` in its
`end`. One line separates it from history; no visible field label or separate
action bar adds height. Sending is the open thread's deed.

- Gap: v2 has no `Thread`, `Message`/bubble, `VirtualFeed` or composer for
  a chat (the `Composer` of `@k2b/editor` is the frame of a letter).
  This recipe draws those shapes only inside `Canvas`; it does not invent
  library props. It renders a bounded history, not an unbounded feed.
- Follow [detail actions](#list-detailtsx-a-list-beside-the-open-entry) for mentions and reactions.
- The history's reverse scroll container starts at the bottom in server
  markup too, while the DOM stays oldest first. A `ResizeObserver` keeps
  it pinned as entries arrive or resize, unless the reader scrolled up;
  then it preserves that text's position. Returning to the bottom resumes
  following. The observer and scroll listener are cleaned up on unmount.
- Replies are an in-memory demo with fixed example times. An application
  supplies its authorized entries and composer, commits through its service,
  and keeps a failed send visible with its draft and a retry path.

- The list scrolls on its own between the filters and the foot; it is
  made once, so a new count or a new group keeps its rows and its scroll.
- On the phone the list with its search is the page and "New chat"
  floats (`Workspace` `primary`); a conversation that opens is the page in
  its place, and its way back returns to the list. The open thread hides the
  create FAB. Its Canvas-owned head puts back and avatar/name (and any thread
  deeds in the `Bar end`) in one 44 px phone bar, without `Pane back` above it.

## touch-list.tsx for selection and details

![Team list at 1440 px](../images/touch-list-1440.png)
![Team list at 390 px](../images/touch-list-390.png)

Use `Workspace touch` to keep the controls large throughout a task.
Use `Row.select.mode` set to `"row"` to make the row select. Its checkbox
and the detail button in `end` are separate keyboard targets. The list
stays mounted beside a `Pane detail`. The address selects the person. Changing the search
changes the scope of `createCollectionSelection`. A name with no matches
shows the `search` motif and “clear the search”.

## touch-signature.tsx for signing a receipt

![Receipt at 1440 px](../images/touch-signature-1440.png)
![Receipt at 390 px](../images/touch-signature-390.png)

`SignatureInput` holds a drawing draft in a full-screen dialog. Done
returns the accepted value to the form. A separate action confirms
the receipt. The example uses fictional data and keeps the value in
memory. A real guest workflow must verify the session and the document
revision on the server. Clear sensitive data on exit, loss of access
or visibility, and loss of connection.

## list-detail.tsx: a list beside the open entry

![list with detail at 1440 px](../images/list-detail-1440.png)
![list with detail at 390 px](../images/list-detail-390.png)

`Workspace` with `Nav` (creating, "New source", as its `primary`), a head `Bar` with `Tabs`;
`Pane.Split` with the list (`List` of two-line `Row`s, the open
one `current`) and a `Pane detail` (head `Bar` with the name and actions,
`Notice tone="bad"` with a way out, `Section`s with `Facts` and `Digest`).

- In `closed`, the workspace shows `preview`. In `search`, no sources
  match. `detailEmpty.widen` gives the results the full width.
- On phones the selected detail becomes the page. See [detail navigation](rules.md#before-building-a-screen).
- Offer Add description at the top where missing text will appear.
  Align optional add actions for checklist, media, links, resources and
  reactions. Keep history and related details open by default. Fold only
  optional event detail when the event remains clear.
- Offer mentions only with working completion and insertion. Keep reactions
  with the related actions. Omit controls that do nothing.
- An error of the open entry is a `Notice` at the top of the detail, not a
  red text somewhere.

## detail-sheet.tsx: details beside, a sheet on the phone

![details beside a note at 1440 px](../images/detail-sheet-1440.png)
![details as a sheet at 390 px](../images/detail-sheet-390.png)

`Workspace` with `Nav` and a head `Bar`; `Pane.Split` with the note and a
`Pane detail phone="sheet"` (head `Bar` with the name and a × `closes`,
`Section`s with `Row`s).

- On the phone the details are a sheet over the note, which stays in sight;
  every way to close it takes the pane's `back`, the note's address without
  the details.
- Use it for details that belong to what stays beside them. A list's open
  entry stays a page of its own on the phone (`list-detail.tsx`).

## form.tsx: a form with server errors and a conflict

![form at 1440 px](../images/form-1440.png)
![form at 390 px](../images/form-390.png)

`Notice tone="warn"` for a conflict that blocks saving; `Band`s of `Field`s
(`Field.Row` for fields side by side); a server error goes into the `error`
of its field; `Choice` and `Check switch` for options; the pane's `foot`
with "Cancel" and the one primary "Save", disabled while the conflict lasts:
a bar at the end of the form on a wide screen, fixed at the bottom of the
phone's window.

- Validation and server answers live in the app's state; the primitives
  only show `error`.
- A long form stands in its own pane or route; a short task above the page
  is a `Dialog` (see `dialogs.tsx`).
- States: `fresh` (nothing sent yet), `errors` ("Required." and the
  server's errors at their fields), `saving` (`Button busy`), `people`
  (people and groups chosen from a search in the field, `Select multiple
  load={…}`), `maker` (free text with suggestions, `Combobox`).

### Owner field

Use a searchable `Select` inside a form. Supply the selected codes,
their known labels and a loader that respects the signal and limit.

```tsx
<Field name="owners" label="Responsible">
  <Select
    multiple
    placeholder="Search people and groups"
    noResults="Nobody found"
    value={owners()}
    onChange={setOwners}
    known={people}
    load={loadPeople}
  />
</Field>
```

## form-detail.tsx: a form beside a list

![form beside a list at 1440 px](../images/form-detail-1440.png)
![form beside a list at 390 px](../images/form-detail-390.png)

The `Nav primary` opens the appointment draft in a `Pane detail`.
Use `Select load` for the customer and technician. Use a fixed list for
duration. Put the date and time together. Explain a disabled reminder
in its label. Save from the pane's `foot`.

- One primary per page: the `Nav primary` "+" is a quiet symbol, and while
  the list is the page on the phone it floats as `Workspace primary`. The
  open form's `foot` holds the page's primary; marked `footFixed`, it
  stands fixed at the bottom on the phone and the floating "New appointment"
  gives way to it.
- On the phone the form is the page; `back` leads to the list.
- States: `errors`, `saving`.

## form-head-action.tsx: the main action in the head, on the phone in the foot

![form with its action in the head at 1440 px](../images/form-head-action-1440.png)
![form with its action in the fixed foot at 390 px](../images/form-head-action-390.png)

An edit page whose "Save" stands at the top right of the page's head
on a wide screen, whatever scrolls, and fixed at the bottom of the
phone's window. The head's "Cancel" and "Save" are
`Button wideOnly`; the pane's `foot` holds the same two buttons with
`footPhoneOnly` and `footFixed`.

- Each width shows the action once: the head's buttons give way under
  1024 px, the foot is not drawn from 1024 px on. The stylesheet chooses,
  so the server's picture is the live one and nothing moves across
  1024 px.
- Use it where the page's main action belongs at the top of a wide
  screen; a form whose buttons end it on every width takes a plain
  `foot` (`form.tsx`).
- States: `saving` (both buttons turn).

## row-box.tsx: an editor for rows of several fields

![positions of an offer at 1440 px](../images/row-box-1440.png)
![positions of an offer at 390 px](../images/row-box-390.png)

The positions of an offer in one `Section`, the totals beside them, with
`RowBox`. Each row is one box in field height: quiet vertical lines part the
fields inside it, space (8 px, floors 12 px) parts the rows, never a line.
Many `Input`s in a grid read as a grid (4 rows of 7 fields are 28 boxes);
this reads as rows.

- **When:** two or more fields per row, several alike rows that people add,
  move and remove (positions, bank accounts, identifiers). **When not:** one
  field per row beside fixed text (one field in the row), fields below each
  other in a form (`Field`), data to read (`Table`).
- **The cells:** a column's `cell` returns a v2 `Input` or `Select`; it takes
  the cell as its field, so its name is the column and the row ("Qty,
  Line item 2"), `required` and `aria-invalid` come from the column, and it
  needs no `Field`. A computed or locked value is a `text` column.
- **A state stands on its cell, never on the box or row:** `ai` (AI tint),
  `missing` (warning tint and edge), `error` (red edge, its sentence under the
  box), `locked` (grey), focus (2 px blue inside the cell). Every problem has a
  sentence of its own (`problem`), the description of its control: what is
  wrong shows under the box, what is missing is only heard, since the amber
  cell keeps its label.
- **Corners:** a cell at a corner of the box carries the box's inner radius
  there, in every arrangement, so the box never cuts the cell's edge.
- **Long text is never cut:** the first cell grows with it, the others stay
  on its first line.
- **The editor follows its column, not the window.** The switch to floors
  follows from the sum of its own columns' least widths (`width`; here 636 px
  with grip and menu); an editor of fewer columns switches later. Below 1024 px
  the type is 16 px and the widths grow by 16/14, so every such column has
  floors: the text over the whole width, the other fields under it with their
  labels. Here two floors down to 464 px, below that without the grip and
  without the net amount (`derived`), and three floors below 356 px (a 320 px
  phone). On the phone a field is 44 px with 16 px type and the row's menu
  stands in the box, top right.
- **Keyboard:** Tab goes from cell to cell, then to the row's menu; Enter in
  the last cell of the last row adds a row; Alt+Up and Alt+Down move the row
  from any cell and keep the focus in it. Moving is spoken; the menu and the
  grip do the same for the pointer. After removing, the next row's menu has
  the focus, else the previous row's, else the empty editor's button; undo
  (`onRestore`) puts back that row alone and focuses it.
- `states`: long texts, one row, empty, and `cells` (every state at a first,
  middle and last cell).

## code-field.tsx: a query to write

![a query in a code field at 1440 px](../images/code-field-1440.png)
![a query in a code field at 390 px](../images/code-field-390.png)

A query console: a `CodeField` in its `Field`, the caret's line and
character in the status row.

- The app draws each line: its own small tokenizer puts the words in
  `CodeField.Token`s by kind. The field never knows the language.
- A word of two letters or more before the caret opens `popup` under it,
  its choices in `CodeField.Option`s. While it is open, `onKeyDown` takes
  ↑, ↓, Enter, Tab and Escape before the field; a choice replaces the word
  through the handle's `replace`, so the caret stands after it and undo
  takes it back. While an input method composes (`composing`), no popup
  opens.
- States: `failed` (the `Field` error, the line's number in the colour of
  wrong, a wavy line under the word), `suggestions` (the popup open), and
  `worst` (a line far wider than the field, more lines than it shows, emoji,
  words that read from the right).

## facts-total-sign.tsx: a calculation whose rows carry their sign

![a payment assigned to an invoice at 1440 px](../images/facts-total-sign-1440.png)
![a payment assigned to an invoice at 390 px](../images/facts-total-sign-390.png)

A payment assigned to an invoice: the payment in plain `Facts`, then the
invoice as a calculation. `Facts total` closes it with what is left to pay;
each row that goes into it carries `sign: "−"` or `sign: "+"` (the minus
sign, U+2212) and an amount without a sign, and the row it starts from has
none.

- The signs stand quiet at the start of the amounts, under each other; the
  amounts end on one edge. Assistive technology reads "plus" or "minus".
- Both `Facts` share `fixedLabels`, so labels and values of the record
  stand on one edge.
- States: `loading` (labels and signs stay, a bar lies on each amount).

## settings.tsx: settings with more than text

![settings at 1440 px](../images/settings-1440.png)
![settings at 390 px](../images/settings-390.png)

The sign-in settings of an app: a `Field` with an `action` that resets it
to its default, a `Select` the operator fixed (`disabled`), allowed
domains in a `TagsInput`, a logo in an `ImageInput`, an icon in an
`IconInput`, an accent colour in a
`ColorInput`, how dark the background is in a `Slider`, a pairing code in a
`CodeInput`, and two `Disclosure`s with questions in a `Section`.

- A field's deed stands at the end of its label line and never moves the
  field; it takes the place of `optional`.
- A choice the person may not change is a dimmed control with the reason
  in its hint, not a missing one.
- States: `empty`, `locked`.

## record.tsx: a record, first tab

![record at 1440 px](../images/record-1440.png)
![record at 390 px](../images/record-390.png)

`RecordHead` in the head `Bar`; `Tabs` as the head of the record's `Pane`.
Create a service request or invoice from `Nav primary`.
Across both columns: a pinned `Notice tone="note"` and `Cells` with the key
statements. Below them a `Pane.Split`: the main column with
`Section "Upcoming"` (`Row yours`, row actions) and a `Section` with a
`Digest timeline activity`; a `Pane side` with a `Canvas` (map) and
`Section` + `Facts`.

- What needs a person comes first; history comes after.
- Area colours (`color`) mark the same area in cells, sections and groups
  (tabs carry no colour).
- States: `empty` (a new customer), `loading` and `failed` (the history,
  which loads on its own: its state stands in its section).

## record-scroll.tsx: a record whose head scrolls away

![record scroll at 1440 px](../images/record-scroll-1440.png)
![record scroll at 390 px](../images/record-scroll-390.png)

`Pane headScrolls detail back` with `RecordHead` (mark, name, `meta`, four
`facts`, a `problem`, `actions`, `tabs`) as its `head`; `Section`s of rows
and a `Section` with `Facts`. Scrolled down, the head goes with the column
and its line stays over the pane's top with the tabs under it. On the
phone the head scrolls away whole and no line comes: the way back stays
with the head's deeds at its end. The contract's fact also stands under
"Details", so the phone leaves it out of the head (`wideOnly`).

- For a tall head only: a head of one line stays a head `Bar`.
- The head's facts in the order of their weight: the line keeps the first
  ones that fit beside the whole name.
- Pass `actions` in place: the line draws its own copy of them.

## record-groups.tsx: a record tab with groups

![record groups at 1440 px](../images/record-groups-1440.png)
![record groups at 390 px](../images/record-groups-390.png)

Use one `Section` for the area and one `Group` per service request.
Put the state and actions in the group head. Show progress once in `Steps`.
The billing table uses two texts per cell and `Progress`. Put related
documents and Print in `Facts inline`. Fold completed requests.

- Never a `Group` inside a `Group`, never a line inside one.
- "You are next" is `Chip yours`, not a red badge.
- A group's state is a quiet dot and its word (`Chip status quiet`): amber
  for what waits, grey for what is done ("Paid"), never a green pill.
- States: `empty`, `loading`, `failed`, in the place of the groups.

## mail.tsx: a list with a reader

![mail at 1440 px](../images/mail-1440.png)
![mail at 390 px](../images/mail-390.png)

Three-line `Row`s (sender, subject, preview) with `unread`, `meta` count,
`time` and `marks`. Put subject search in `FilterBar` below the tabs. The reader: head `Bar`
with the subject as `Text type="lead"` and actions; a `Bar` with `Inline`
chips; `Notice tone="ai"` for the summary; one `Band` per message with a
sender `Row` (avatar, icon buttons in `end`), `Prose`, `Tiles`.

- A colleague's internal note in the thread is a `Notice tone="note"` with
  `title` and `meta` (who, when).
- The reply: `Composer` from `@k2b/editor/composer` (styles in
  `@k2b/editor/composer.css`) is its frame: `head` to whom, the text as
  `children`, `tools` and `actions` in the foot. Use a band
  across the reader (`variant="band"`, in a `Canvas sticky`): no frame, the
  text larger, the composer grows with its text and its foot stays at the
  bottom of the view. Without `@k2b/editor`, a
  `Band` with a `Field` and `<Input multiline />`, followed by a `Bar` whose
  `end` holds "Send" as a default button ("New message" is the `Nav
  primary`).
- In `closed` the workspace shows `preview`. In `search` the empty reader
  and divider disappear. Clear the search to restore the threads.

## overview.tsx: an overview of things with a face

![overview at 1440 px](../images/overview-1440.png)
![overview at 390 px](../images/overview-390.png)

The overview links to pending requests in a `StatusRow`. The warning
chip goes in `marks` so it can move below the link on a phone. Each base
uses the same colour and symbol in `Nav` and in `Tiles variant="card"`.

- Cards show `stats`, `people` and a `foot`. The `create` card
  offers templates as `choices` and stays visible in the `empty` state.
- The `List` uses one two-line `Row` per recent entry. Each type of entry
  has its own `mark` and keeps its colour across the app.
- Use [`Digest timeline activity`](primitives.md#digest) for history.
  Keep the history open. Put extra facts in event details. Escape closes them.

## home.tsx: the home of one place

![home at 1440 px](../images/home-1440.png)
![home at 390 px](../images/home-390.png)

Group related resources in a `Section`. Each `Row` has a `mark`,
figures on the second line and a state chip in `marks`.
A `Digest timeline activity` shows the latest changes.

- For drag operations follow [Board](primitives.md#board).
- A state that needs a person (a failed workflow, new form entries) stands
  in its row and as a `dot` on its sidebar entry.
- States: `quiet` (a day without anything that needs a person).

## files.tsx: a folder with list, grid and selection

![files at 1440 px](../images/files-1440.png)
![files at 390 px](../images/files-390.png)

The active navigation entry names the folder. The `Nav primary` offers
Upload and New folder on both screen sizes. `FilterBar` puts
`ListOrder` in `end` and shared layout choices in `display`.
The list is a `Table` with `select`, `group` (folders,
files), a `mark` column with thumbnails and types, an `avatar` column; the
open file is a `Pane detail` with `Preview`, a bar of deeds, `Facts` and
a versions section. Show sharing in the file facts. `Nav` shows drives with `color` and a storage `quota`.

- Use `folder` for an empty folder. With no matches, `search` or `filter`
  replaces the whole split or grid. Keep the controls above it.
- Put Open and Delete together in [`rowAction`](primitives.md#table).
  Read the file key from the address. Back and Close keep the list filters.
- Follow [preview geometry](primitives.md#preview) for the viewer.
- `SelectionBar` keeps filters in place. Put Delete in its danger menu.
  When `UnsavedBar` already occupies that position, use a status row.
- States: `grid` (`Tiles variant="media"`), `selecting` (three photos).

## settings-page.tsx: a settings page

![settings-page at 1440 px](../images/settings-page-1440.png)
![settings-page at 390 px](../images/settings-page-390.png)

The page starts with its settings.
A `Table` shows a switch for each account type. Its `phone` rows use the same switches. Other settings
use `Setting` rows in a `SettingsCategory` per topic: a default value, an unsaved change, a unit,
a warning and a folded setting. A `Pane side` lists the sign-in
methods and shows who changed what in a `Digest timeline activity`.
One draft tracks the whole form. The [`UnsavedBar`](rules.md#before-building-a-screen)
shows the number of changes and lets you discard or save them. The example
confirms a save locally. In an application, return the values the server saved.

- In the `saved` state, the bar stays hidden until you change a value.

## table.tsx: a searchable table

![table at 1440 px](../images/table-1440.png)
![table at 390 px](../images/table-390.png)

Use `FilterBar search` with `statements="below"` for invoice search.
The `Table` uses widths, a state column
as a quiet dot and its word (`Chip status quiet`: grey for open, red only for
overdue), an amount column `align: "end"`, the reminder only on the rows it
applies to, `drop` on the columns that matter
least, and `phone(row)` so the phone shows two-line rows instead of a cut
table. `open(row)` gives each row the address of its invoice (on the phone
too). `Table.empty` shows `done` for no open invoices. The `search`
example shows a term with no matches. Clear it in the sentence.
`loading` holds the place of the rows.

- Row deeds are symbols in the one trailing cell (`rowAction`).

## table-expand.tsx: a table whose row unfolds

![table with an open row at 1440 px](../images/table-expand-1440.png)
![table with an open row at 390 px](../images/table-expand-390.png)

Articles with their stock: `Table` with `rowKey`, `virtual` and `expand`.
`expand.content(row)` shows the stock per warehouse under the open row as
`Facts` with a `total`, and one deed (`Transfer`). The chevron at the start
of the first cell opens and closes the row; on the phone it stands at the
row's end. The rows open no page of their own, so a press anywhere on a row
unfolds it too. One row is open at a time, Escape folds it, and the row and
the rows above it stay where they are. `open` and `onOpenChange` keep the
open row in the app's hands, so it can stand in the address.

- Put into the details what belongs to the row but does not fit a column:
  places, positions, a short history. A whole record opens as its own page.
- Rows without details leave out their chevron with `when(row)`.

## table-signs.tsx: signs before the words of a column

![payments with signs at 1440 px](../images/table-signs-1440.png)
![payments with signs at 390 px](../images/table-signs-390.png)

A column with `icon` leads its words with a sign of 16 px, then 6 px, then the word.
Each way of payment has one. Among the states only "Paid" and "Overdue" have one.

- Not every state needs a sign, only one that helps to find the row.
- All words of a column start on one line: a row without a sign keeps the
  place. A sign never replaces the word, and a cell without words shows none.
- The place takes 22 px of the column: include them in its `width`.
- The sign takes the tone of the cell's first word (`Text tone`, a `Chip`
  with coloured words, a danger `Button`). Of the quiet chips only `warn` and
  `bad` colour their words.
- On the phone the app gives the sign with `Text icon` in its own lines.

## table-without-head.tsx: a short table without its head

![positions without column heads at 1440 px](../images/table-without-head-1440.png)
![positions without column heads at 390 px](../images/table-without-head-390.png)

The four items in a quote use `Table head={false}` in a `Section`.
Each quantity includes its unit. The last row sums the amounts.
Column names stay available to assistive technology. The rows fit
even a phone, with room for a long item name to wrap.

- Leave out the head only for a short table whose cells say what they are.
  A long table, or one to compare down a column, keeps it.
- Without a head nothing sorts, sizes or selects all rows, so a table people
  sort or select in keeps its head.

## filtered-table.tsx: a table people filter, sort and group

![filtered table at 1440 px](../images/filtered-table-1440.png)
![filtered table at 390 px](../images/filtered-table-390.png)

`defineListQuery` declares search, filters, sorts and grouping. The
example uses a small local array and `history="manual"`. In a Cloud
application, pass the query state to the service and follow the
[URL contract](list-queries.md). The screen uses the same query for
the headers, the filter sheet and the grouping menu.

- Put the search and funnel together in `FilterBar statements="below"`
  under the tabs. Only the current tab counts rows.
- Try the sortable headings with the keyboard. Use `tableOrder` for the
  direction and target. Place `ListOrder sort={false}` in `FilterBar quick`
  to keep the grouping button beside the filter on phones.
- The pending example puts `Pending` in `Pane above`, between the tabs and the
  search. See the [order above a table](list-queries.md#search-above-a-list-or-table). Each tile sets the
  status filter and takes it away again. An empty array leaves no gap.
- The address opens the order in a `Pane detail`. Close and Back keep the list mounted.

## article-table.tsx

![Articles in a wide pane](../images/article-table-1440.png)
![Article rows on a phone](../images/article-table-390.png)

Use the same query, group keys, selection and paging source in `Table` and
`Tiles`. The server counts the entire group and confirms which results
are eligible. The first 18 returns belong to a group of 19. Select all
results and clear one checkbox to see the exception survive a view change.
Use `rowAction` and the media tile's `action` for the same preview; `rowAction` takes a list for two shortcuts, such as open and delete.
The picture opens the article in a `Pane detail`. Its checkbox only changes the selection.
Keep the quick preview in a `Dialog` with `foot={null}`. Link the item title to the record.

In `sortError`, press a column heading and retry the failed sort.
The query holds the previous pages during the request. Show them only
while the search, filters, group, permissions and underlying data still match.

Put `Tabs` in `Bar.start` without a location title. Put the list and tile buttons in a named
`Tools` group in `Bar.end`. At widths from 660 to 767 px, the column
headings still fit but the filter bar has folded. Move `ColumnMenu` into
the head for those widths.

## period-picker.tsx

![Invoices in the chosen period](../images/period-picker-1440.png)
![Invoices on a phone](../images/period-picker-390.png)

Filter invoices by date. Try `open`, `from`, `until` and `months` for the
calendar, `column` for the same filter in two places, and `report` for a
custom trigger with a 92-day limit. Only confirmed dates change the rows.
No total stands [above the invoices](rules.md#numbers-above-a-list).

## receipt-table.tsx

![Receipts by due date](../images/receipt-table-1440.png)
![Receipt groups on a phone](../images/receipt-table-390.png)

The due date groups have a count beside the heading and a total at the
opposite edge. Both come from the full result. The next page continues
the current group. The failed page can be retried without losing rows.
In `sortError`, the due date groups and totals stay visible through the
first failed sort. The address changes when the retry succeeds.
The count and grouping button share an `Inline` in `FilterBar quick`.
A receipt opens in a `Pane detail`. Back keeps the group and scroll position.

## editable-table.tsx

![Editable orders with a computed net amount](../images/editable-table-1440.png)
![The pencil and locked rows on a phone](../images/editable-table-390.png)

Open a value with the pencil, a double click, F2 or Enter. The cell
keeps its place while a long draft grows over adjacent cells. Changing
the gross amount updates the computed net amount and the group total
after confirmation. The example checks the revision from the start of
the edit and demonstrates a safe retry, a conflict and lost write access.

## tile-buttons.tsx

![Choose a pickup location, attachments and a document](../images/tile-buttons-1440.png)
![Pickup choices on a phone](../images/tile-buttons-390.png)

Put the tiles in `Inline wrap` to share a line while there is room.
Use `TileButton type="radio"` with a shared `name` for one pickup location.
Group the choices in a labelled `radiogroup`. Use `type="checkbox"` for
attachments that can travel together. The inspection report is available
only at the workshop. An ordinary tile creates a document. The print preview
uses `pressed` to show whether the summary is open.

## actions.tsx: where deeds stand

![actions at 1440 px](../images/actions-1440.png)
![actions at 390 px](../images/actions-390.png)

The head `Bar` holds `Tabs`, a named refresh button and a `Menu` with
choices and toggles. New quote opens a shared draft.
Choose the template in the first field of the draft. Each `Row` stands in a
`Menu.Context` and has a `Button pressed` star and a "…" `Menu` with the
same entries in its `end`. The offer the address names opens in a
`Pane detail` with its own deeds; `Button busy` while it sends, and a
`Notice` with a `disabled` action that says why.

- One list of entries feeds the row's "…" and its right-click.
- Ask for confirmation before deleting. Offer Undo in a toast.

## dialogs.tsx: a dialog, a question, a toast

![dialogs at 1440 px](../images/dialogs-1440.png)
![dialogs at 390 px](../images/dialogs-390.png)

Members of a space in `Section`s. "Invite" opens a `Dialog` with
`Field`s and its own primary in the foot (a sheet on the phone);
`Workspace primary` opens the same dialog. Removing a member asks with
`Dialog.confirm`, then a toast offers "Undo"; "Send again"
answers with a toast with `status` `ok` or `bad`.

- Check [dialog width and margins](primitives.md#overlays-dialog-menu-popover-toast).
- A menu entry that opens `Dialog.confirm` returns nothing (`void`), so
  the menu closes while the question asks.
- The open state of the dialog lives in the screen (`open`,
  `onOpenChange`).
- One primary path. Form-changing alternatives go into a `Choice` at the
  top; alternatives using the same fields go into a quiet footer `Menu`.
  Keep a single task in `Dialog` without tabs. For several categories of one
  resource's settings, use [`SettingsDialog`](primitives.md#overlays-dialog-menu-popover-toast).

## dialog-form.tsx: a form in a dialog

![a form in a dialog at 1440 px](../images/dialog-form-1440.png)
![a form in a dialog at 390 px](../images/dialog-form-390.png)

A folder's files in a `Section`; a row's "Share publicly" opens a
`Dialog` (`mark`, `meta` with the file's name) with one `Field.Beside`:
the labels in a column of 132 px beside their controls, a hint or an
error under its control. On the phone's sheet (below 428 px of the group)
the labels stand over their controls. `status` says in the foot what the
link will allow, beside "Cancel" and the one primary.

- One `Field.Beside` holds the dialog's fields; it switches by its own
  width, never by the window's. The dialog is 560 px wide by that alone,
  so five short values of a `SegmentedControl` fit beside the labels.
- "optional" marks the fields that may stay empty, as in every form.
- States: `dialog` (open), `error` (open after the password was
  refused).

## start.tsx: the first start of an app without data

![start at 1440 px](../images/start-1440.png)
![start at 390 px](../images/start-390.png)

A person opens a workspace for the first time. No sidebar and no
switcher: a `Pane center` with one `Text type="lead"` line ("Create your
first notebook") and `Tiles variant="card" perRow={4}`. Each card
shows a `preview` of what it makes across its top (`{ page }` for the
blank way, `{ table }` with a template's first table, `{ icon }` where
there is nothing to show), its `Mark` in the app's colour, its name and
`meta` ("6 pages"). The whole card opens the dialog that makes it:
`onOpen`, or `href` to an address that opens the dialog.

- The blank way first, then at most three templates; the rest stay in
  the dialog's choice, which a quiet line under the cards says.
- Four in one row on a wide screen, 2 × 2 where four do not fit and on
  the phone; the line stands centred, on the phone at the start.
- An app with one way to start puts its primary `Button` in an `Inline`
  under the line instead of cards; it stands centred like the line. A
  `Section` under it (what a person still follows, such as bases being
  deleted) keeps the start block's 920 px, centred, and draws no line
  under it as the pane's last section.
- States: `grids` (the first base: tables and a sign for the blank base),
  `single` (one way to start, with a section under it).

## states.tsx: the states of a list

![states at 1440 px](../images/states-1440.png)
![states at 390 px](../images/states-390.png)

The active tab shows the result count. The problem and the notice stand in
`Pane above`, before the search. See the [order above a table](list-queries.md#search-above-a-list-or-table).
Use `welcome` before the first delivery. With no matches, `Empty` shows
`search` or `filter`. Its `inlineAction` clears the search or filters.
`Failed` shows `error` with an underlined retry. `Done` announces the
last check to screen readers. A `Notice` names a problem to fix.
`StatusRow` announces automatic reconnection.

SSR supplies the initial rows; this recipe has no loading scene. For marked
later loads and their exact shapes, use `mockup/starter.html` and
[the loading rules](look.md#loading-without-real-content).

- Keep the head and filters in place while the result changes.

## loading-parts.tsx: an own drawing that loads in its own shape

![loading-parts at 1440 px](../images/loading-parts-1440.png)
![loading-parts at 390 px](../images/loading-parts-390.png)

The inbox of a shared folder as a port's markup in a `Canvas`: each entry
has a 32 px sign, its name, a quiet line of who sent it and when, and its
size. Its `loading` state keeps the markup and puts a placeholder in each
place: `Loading.Lead` in the sign's box, `Loading.Text` for each line of
words, in that place's font. The first bar has `said`.

- Use the parts only in your own markup; a list of `Row`s loads with
  `Loading`, a `Table` with its own `loading`.
- Each row keeps its height: a bar is as high as a line of the text of its
  place, and the lead fills the box of the sign it stands for.

## illustrated-states.tsx: empty and failed with an illustration

![illustrated-states at 1440 px](../images/illustrated-states-1440.png)
![illustrated-states at 390 px](../images/illustrated-states-390.png)

Follow [the state rules](rules.md#before-building-a-screen).
The folder demonstrates `Empty` and `Illustration`. In `no results`, the
`search` motif sits above the quoted term. “clear the search” restores
the folder. `Failed` shows `error` and an underlined retry in its sentence.
See [available motifs](primitives.md#states).

## content.tsx: a page to read

![content at 1440 px](../images/content-1440.png)
![content at 390 px](../images/content-390.png)

A head `Bar` with the title as `Text type="lead"`, a ghost "Share" and
the one primary "Edit" (mirrored as `Workspace primary`); a `Band`
with the text as `Prose markdown` (rendered safely: no raw HTML, no images,
only web and mail links); a `Section` with a key in `Facts` (`mono`,
`copy`); the files as `Tiles` in a `Section`; a plan of its own
in a `Canvas` with `height`, directly in its `Section`. `states` exports
empty (`Empty`), loading (`Loading` rows) and failed
(`Failed`), each in place of the text below the head.

- Keep chapter and history markers compact and vertically centred. Limit
  the rail to half the available height. Let it scroll and fade the edge
  when more entries follow.
- Follow [preview geometry](primitives.md#preview) for files and the viewer.
- Writing the text happens behind "Edit": the Markdown editor of
  `@k2b/editor` (`createEditor`, `Editor`, `Toolbar`; styles in
  `@k2b/editor/styles.css`) in a `Canvas`, where its toolbar follows v2. Its
  bubble, slash and toolbar menus still open in the v1 look (gap).
- Code to read and copy is a `Facts` item with `mono` and `copy`; a code
  block with highlighting is a gap. Media open from their `Tiles`; the
  large view of a picture, video or PDF is `Lightbox`.
- A chart is a `Chart` of `@k2b/ui` in a `Canvas` in its `Section`, sized
  `style={{ height: "100%" }}`. Inside `.k2-ui` it takes the v2 font, the
  meta role (12 px), the v2 inks and lines, the surface as separator in
  both themes, the text edge in a `Canvas`, and a tooltip like a v2
  overlay. `v2.css` alone is enough. This recipe draws a plan of its own.
- A state timeline (`kind="stateTimeline"`) takes `now` from the page (the
  server's request time, never a clock in the component) and draws it as a
  thin line with "Now" on its time axis; runs of seconds stay 3 units wide, centred on their
  start; a start still to come has `planned: true` and is an outline that
  says "planned".
- While it loads, fails or has no data, put `Loading`, `Failed` or `Empty`
  inside the `Canvas`: with a `height` it keeps that height, so nothing moves.

## public-page.tsx: a page for visitors

![public-page at 1440 px](../images/public-page-1440.png)
![public-page at 390 px](../images/public-page-390.png)

A page that people open without signing in, without the Cloud shell (a
venue's programme, a public form, a share). In Cloud it stands in
`MinimalLayout ui="v2"`. A head `Bar` with the brand as `RecordHead` (its
initials on its colour) and the one task as the primary with short words.
The exception stands on its row. The status row does not count it again.
The programme is one `Table` grouped by day: the event with when, where and its type (the title
keeps the room at 1024), its host as `Avatar` (every event has one, so every
phone row leads with a mark and the text edge never jumps), the seats taken
as `Progress` (a value with a limit gets a meter), and the seats: a `Chip`
with colour, sign and word only for the exceptions (booked out, almost full),
quiet words for the rest. A page to read has nothing to drag: the columns after the event
and the side column keep a width `{ fixed }`. On the phone each event is a row of two
lines with its seats. A `Pane side` holds the visit and only what the table
does not say: free places today as one meter, the way in as `Facts`, and
access as a `Section` of its own (good news is no notice). Seats read one way everywhere: free seats in words beside the meter of
what is taken. The host shows as a face and a name. Each date is said once.
`states` exports kiosk (the same page on a wall screen: no task, what runs now
marked "running" on its row, "refreshes every minute" in the head), empty
and failed.

- A visitor page has no rail and no sidebar: the brand stands in the head.
- A kiosk refreshes itself and says so in words, never with a button.
- A long title wraps (`wrap`) before it is cut, and a range of numbers in it
  (1920–1960) stays on one line.
- Gaps: the brand mark (`Mark`) and a larger kiosk type come with the
  identity primitives; a phone row of a table may still wrap a long title; a
  longer brand name or task still gives the phone head a second row.
