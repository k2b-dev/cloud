# Recipes

A recipe is a whole screen in one file under `recipes/`, with sample data at
the top and one default export. Copy the file, keep its structure, replace
the data. Recipes are the way without a mockup: a small change, a
draft, and a good base for a mockup. A screen that
has an approved mockup is ported from it instead ([mockups](mockups.md)). Recipes are port-phase code. They compile with the version of `@k2b/ui`
that they ship in (`port/check.mjs` names the earliest one). The
pictures in `images/` are drawn from these files (light, 1440 and 390 px). In
the Cloud repository, `packages/ui/scripts/v2-preview.ts <screen.tsx> --png <dir>`
draws them; the published package does not ship that script. A browser test
checks the layout, outline and content of every recipe; it does not compare
the pictures.

Read the recipe file next to its picture: each part in the code is one
thing you can point at in the image.

Most recipes also export `states`: the same screen empty, loading, failed
or in another state that fits it (a form while it saves). Fibel's examples
switch between them, and the browser test checks each one. A state stands
where the data would stand; the head and the status row never move. A
state that shows an open menu, panel, dialog or toast is `{ render, press }`:
the screen, and the names of the buttons and menu entries a person presses,
in order, to open it.

## The recipes and the look

Every screen must meet [the look](look.md), recipes included. The recipes
and pictures of this version show the structure of each screen (which
primitive stands where, the states, the phone), not yet its identity: by
the wireframe check in look.md, each of them is still a wireframe. Copy
the structure, then add what look.md asks. Where a part is missing, write
the gap at its place and name it in your report. Never copy a recipe's
bare look as the result.

| Recipe | What it still lacks (rule in look.md) |
| --- | --- |
| `frame`, `list-detail`, `mail`, `actions` | hero (1), marks and one data picture per row (3), tinted head of the open entry (5), two-column detail on a large screen (12) |
| `table`, `filtered-table`, `states` | hero with its trend (1), marks and a data column (3), the screen filled with real data, a context column on a large screen (12) |
| `record`, `record-groups`, `record-scroll` | tinted object head with sign and key facts (5), people beside what they did (3) |
| `form`, `form-detail`, `form-head-action`, `settings` | the object's tinted head (5); settings as `Setting` rows (10) |
| `dialogs`, `dialog-form`, `content` | marks and people in rows (3), a large screen that uses its room (12) |

Each rebuilt recipe carries its screen brief (look.md, "Write the screen
brief") at the top of its section here.

## calendar.tsx — appointments

![Calendar at 1440 px](../images/calendar-1440.png)
![Calendar at 390 px](../images/calendar-390.png)

A `Pane` with a controlled `Calendar`. The app places a delivery filter in
`toolbar` and shows the chosen day or appointment in the head. December 17
has more appointments than fit in a day. Narrow the pane for the agenda,
or move to January for an empty month.

## frame.tsx: the frame of an app

![frame at 1440 px](../images/frame-1440.png)
![frame at 390 px](../images/frame-390.png)

`Workspace` with `detail` and `detailEmpty`; a `Nav` with two groups
(a group `action`, a `dot`, a folding "More", a `foot`) and creating as
its `primary` ("New order", the "+" beside the app's name, mirrored as
`Workspace primary` for the phone); a head `Bar` with `Tabs` (a menu tab
"More"); a list `Pane` with `width`, `scrollKey` and a
`StatusRow`; the open entry as `Pane detail` with `back`, a head `Bar`
and a status `Bar` with `Inline` chips.

- What is open comes from the address. Without an open entry the detail is
  not rendered, and `detailEmpty` holds its
  place, so nothing moves when it opens.
- In a narrow window the sidebar becomes a drawer behind a button in the head; on
  the phone the open entry is the page and `back` is its one way back.
- States: `closed`, `empty`, `loading`, `failed`.

## tree.tsx: folders as a tree

![folders as a tree at 1440 px](../images/tree-1440.png)
![folders as a tree at 390 px](../images/tree-390.png)

`Nav` with a plain group ("Recent", "Favourites") and a group with `tree`
(folders; "Website" is `current`, so the way to it is open; "Archive" and
"Texts" are `branch` and load on the first open; "Customers" has `more`); a
head `Bar` with the `Path`; uploading is the `Nav primary`; a `Pane` with a
`StatusRow` and a `Table` with `tree` (folders and files as rows in
levels; the open file is `current`, so its folder starts open).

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
a plain group with the filters ("Unread" with its count, "For you",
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
in incoming/outgoing bubbles, quiet event rows ("Mira took over"), a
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
stays mounted while the dialog shows one person. Changing the search
changes the scope of `createCollectionSelection`.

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
`Pane.Split` with the list (`StatusRow`, `List` of two-line `Row`s, the open
one `current`) and a `Pane detail` (head `Bar` with the name and actions,
`Notice tone="bad"` with a way out, `Section`s with `Facts` and `Row`s).

- On the phone the detail pane leaves. Open an entry as its own route there.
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

## form-detail.tsx: a form beside a list

![form beside a list at 1440 px](../images/form-detail-1440.png)
![form beside a list at 390 px](../images/form-detail-390.png)

Creating is the `Nav primary` "New appointment" (no head: it only named the
place); the open form is a `Pane detail` beside the list, so the list stays in view while it is
filled in, with `Select`, `DateInput`, `Input`, `Choice` inside a `Field`, a
multiline `Input`, and `Check`s, one of them `disabled` with the reason
in its words. Its `foot` saves with the page's one primary, "Create appointment".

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
Across both columns: a pinned `Notice tone="note"` and `Cells` with the key
statements. Below them a `Pane.Split`: the main column with
`Section "Upcoming"` (`Row yours`, row actions) and a `Section` with a
`Digest` and a `more` link; a `Pane side` with a `Canvas` (map) and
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

A `Band tone="note"` with the one statement of the tab; one `Section` for
the area with a `summary`; one `Group` per delivery with
`meta`, a `state` chip and actions. Inside a group: a strong sentence, its
way as `Steps`, a `Table` with two-line cells and `Progress`, `Facts inline`
with a print button. A finished group is `folded`.

- Never a `Group` inside a `Group`, never a line inside one.
- "You are next" is `Chip yours`, not a red badge.
- A group's state is a quiet dot and its word (`Chip status quiet`): amber
  for what waits, grey for what is done ("Paid"), never a green pill.
- States: `empty`, `loading`, `failed`, in the place of the groups.

## mail.tsx: a list with a reader

![mail at 1440 px](../images/mail-1440.png)
![mail at 390 px](../images/mail-390.png)

Three-line `Row`s (sender, subject, preview) with `unread`, `meta` count,
`time` and `marks`; `StatusRow` with select-all. The reader: head `Bar`
with the subject as `Text type="lead"` and actions; a `Bar` with `Inline`
chips; `Notice tone="ai"` for the summary; one `Band` per message with a
sender `Row` (avatar, icon buttons in `end`), `Prose`, `Tiles`.

- A colleague's internal note in the thread is a `Notice tone="note"` with
  `title` and `meta` (who, when).
- The reply: `Composer` from `@k2b/editor/composer` (styles in
  `@k2b/editor/composer.css`) is its frame: `head` to whom, the text as
  `children`, `tools` and `actions` in the foot. Mail writes it as a band
  across the reader (`variant="band"`, in a `Canvas sticky`): no frame, the
  text larger, the composer grows with its text and its foot stays at the
  bottom of the view. Without `@k2b/editor`, a
  `Band` with a `Field` and `<Input multiline />`, followed by a `Bar` whose
  `end` holds "Send" as a default button ("New message" is the `Nav
  primary`).
- State `closed`: no message is open. `detailEmpty` has a `hero`: a `Heat`
  of the mails per day whose `summary` sums up the year ("… emails in the
  last 12 months · average … per day"). The hero is made once in the
  component and handed over, never written inside the `detailEmpty` object.

## overview.tsx: an overview of things with a face

![overview at 1440 px](../images/overview-1440.png)
![overview at 390 px](../images/overview-390.png)

The Grids overview links to pending requests in a `StatusRow`. The warning
chip goes in `marks` so it can move below the link on a phone. Each base
uses the same colour and symbol in `Nav` and in `Tiles variant="card"`.

- Cards show `stats`, `people`, a `foot`, and a `trend`. The `create` card
  offers templates as `choices` and stays visible in the `empty` state.
- The `List` uses one two-line `Row` per recent entry. Each type of entry
  has its own `mark` and keeps its colour across the app.
- A `Digest timeline` in the side pane highlights the object and puts the
  actor, time, and place below it. A form or workflow uses `icon: "code"`
  and `actor: null`. Open a change to see its details and related links.

## home.tsx: the home of one place

![home at 1440 px](../images/home-1440.png)
![home at 390 px](../images/home-390.png)

The homepage of a base starts with `Cells` and a `trend` on the first
figure. Each `Section` groups related entries. Each `Row` has a `mark`,
figures on the second line, and a state chip in `marks`. A `Digest timeline`
shows the latest changes.

- A state that needs a person (a failed workflow, new form entries) stands
  in its row and as a `dot` on its sidebar entry.
- States: `quiet` (a day without anything that needs a person).

## files.tsx: a folder with list, grid and selection

![files at 1440 px](../images/files-1440.png)
![files at 390 px](../images/files-390.png)

Two full-width rows above list and detail: a head `Bar` with `Path`, a
sharing `Chip` and the search as its symbol; creating is the `Nav primary`
"+" with its ways ("Upload", "New folder"); the recipe passes only
"Upload" as `Workspace primary`, where a screen passes both
([rules](rules.md#the-main-actions));
then the `FilterBar` with `results` and `end` (`ListOrder`, a `Menu` for
list or grid). The list is a `Table` with `select`, `group` (folders,
files), a `mark` column with thumbnails and types, an `avatar` column; the
open file is a `Pane detail` with `Preview`, a bar of deeds, `Facts` and
sections for sharing and versions. `Nav` shows storages with `color` and
the storage's `quota`.

- While files are selected, `StatusRow selection` takes the bar's place at
  the same height.
- States: `grid` (`Tiles variant="media"`), `selecting` (three photos).

## settings-page.tsx: a settings page

![settings-page at 1440 px](../images/settings-page-1440.png)
![settings-page at 390 px](../images/settings-page-390.png)

The page starts with key figures in `Cells`. A `Table` shows a switch for
each account type. Its `phone` rows use the same switches. Other settings
use `Setting` rows in a `Section` per topic. A `Pane side` lists the sign-in
methods and shows who changed what in a `Digest timeline`.
One draft tracks the whole form. The [`UnsavedBar`](rules.md#the-main-actions)
shows the number of changes and lets you discard or save them. The example
confirms a save locally. In an application, return the values the server saved.

- In the `saved` state, the bar stays hidden until you change a value.

## table.tsx: a table with a status row

![table at 1440 px](../images/table-1440.png)
![table at 390 px](../images/table-390.png)

`StatusRow` with the lead ("14 open"), facts computed from the rows (sum,
overdue) and a filter button at the end; `Table` with widths, a state column
as a quiet dot and its word (`Chip status quiet`: grey for open, red only for
overdue), an amount column `align: "end"`, the reminder only on the rows it
applies to, `drop` on the columns that matter
least, and `phone(row)` so the phone shows two-line rows instead of a cut
table. `open(row)` gives each row the address of its invoice (on the phone
too); `empty` says "No open invoices." in place of the table, and
`loading` would hold its place while the rows load.

- The lead says the one thing; the rest are facts, which leave on the phone.
- A deed per row is a `Button variant="text"` in its own last column.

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
- The pending example puts `Pending` above the table in the pane's
  scrolling content. An empty array leaves just the table.

## article-table.tsx

![Articles in a wide pane](../images/article-table-1440.png)
![Article rows on a phone](../images/article-table-390.png)

Use the same query, group keys, selection and paging source in `Table` and
`Tiles`. The server counts the entire group and confirms which results
are eligible. The first 18 returns belong to a group of 19. Select all
results and clear one checkbox to see the exception survive a view change.
Use `rowAction` and the media tile's `action` for the same preview; `rowAction` takes a list for two shortcuts, such as open and delete.
The picture opens the article. Its checkbox only changes the selection.

In `sortError`, press a column heading and retry the failed sort.
The query holds the previous pages during the request. Show them only
while the search, filters, group, permissions and underlying data still match.

Keep the title and `Tabs` together in `Bar.start` so the tabs can use a
second line in narrow panes. Put the list and tile buttons in a named
`Tools` group in `Bar.end`. At widths from 660 to 767 px, the column
headings still fit but the filter bar has folded. Move `ColumnMenu` into
the head for those widths.

## period-picker.tsx

![Invoices in the chosen period](../images/period-picker-1440.png)
![Invoices on a phone](../images/period-picker-390.png)

Filter invoices by date. Try `open`, `from`, `until` and `months` for the
calendar, `column` for the same filter in two places, and `report` for a
custom trigger with a 92-day limit. Only confirmed dates change the total.

## receipt-table.tsx

![Receipts by due date](../images/receipt-table-1440.png)
![Receipt groups on a phone](../images/receipt-table-390.png)

The due date groups have a count beside the heading and a total at the
opposite edge. Both come from the full result. The next page continues
the current group. The failed page can be retried without losing rows.
In `sortError`, the due date groups and totals stay visible through the
first failed sort. The address changes when the retry succeeds.
The count and grouping button share an `Inline` in `FilterBar quick`.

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

The head `Bar` holds `Tabs`, a `Popover tip` on the refresh button, a
`Menu` "Filter" with ticked entries (a `Popover` in the head leaves on the phone),
and a `Menu` with a choice section and toggles. Creating is the `Nav
primary` "New quote" with its choices (`items`, a submenu for the
templates). Do not copy that chooser: a blank offer and one from a template
are kinds of one draft ([rules](rules.md#the-main-actions)). Each `Row` stands in a
`Menu.Context` and has a `Button pressed` star and a "…" `Menu` with the
same entries in its `end`. The offer the address names opens in a
`Pane detail` with its own deeds; `Button busy` while it sends, and a
`Notice` with a `disabled` action that says why.

- One list of entries feeds the row's "…" and its right-click.
- Deleting answers with a toast and "Undo".

## dialogs.tsx: a dialog, a question, a toast

![dialogs at 1440 px](../images/dialogs-1440.png)
![dialogs at 390 px](../images/dialogs-390.png)

Members of a space in `Section`s. "Invite" opens a `Dialog` with
`Field`s and its own primary in the foot (a sheet on the phone);
`Workspace primary` opens the same dialog. Removing a member asks with
`Dialog.confirm`, then a toast offers "Undo"; "Send again"
answers with a toast with `status` `ok` or `bad`.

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

A person opens Notebooks or Grids for the first time. No sidebar and no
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

A list with a `StatusRow` and its states in the place of the rows:
`Empty` for nothing yet and another `Empty` for nothing behind a filter,
`Failed` with "Try again". A `Notice tone="bad"` names the deed for a
problem a person must fix; a connection that retries on its own says so in
the `StatusRow` facts.

SSR supplies the initial rows; this recipe has no loading scene. For marked
later loads and their exact shapes, use `mockup/starter.html` and
[the loading rules](look.md#loading-without-real-content).

- The head and the status row never move between the states.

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

A folder uses the same `Empty` in a pane or a section. Choose a shared
`Illustration`, give a short title, and put the link in the sentence
with `text="Drop files here or {action}."` and `inlineAction`. A failed
load uses `Failed` and `retryLabel`. Keep the graphic at its natural
size in the surrounding free space. [States](primitives.md#states)
lists the available drawings.

## content.tsx: a page to read

![content at 1440 px](../images/content-1440.png)
![content at 390 px](../images/content-390.png)

A head `Bar` with the title as `Text type="lead"`, a ghost "Share" and
the one primary "Edit" (mirrored as `Workspace primary`); a `Band`
with the text as `Prose markdown` (rendered safely: no raw HTML, no images,
only web and mail links); a `Section` with a key in `Facts` (`mono`,
`copy`); the files as `Tiles` in a `Section` with a count; a plan of its own
in a `Canvas` with `height`, directly in its `Section`. `states` exports
empty (`Empty` with "Write text"), loading (`Loading` rows) and failed
(`Failed`), each in place of the text below the head.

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
initials on its colour) and the one task as the primary with `keep` and short
words, so on a phone the brand and the task share one row and nothing floats
over a row; the status row names what asks to act as toned chips ("1 nearly
full", "1 fully booked"), and only on a quiet day the day's count, never the
figures a group head or a column repeats. The programme is one
`Table` grouped by day: the event with when, where and its type (the title
keeps the room at 1024), its host as `Avatar` (every event has one, so every
phone row leads with a mark and the text edge never jumps), the seats taken
as `Progress` (a value with a limit gets a meter), and the seats: a `Chip`
with colour, sign and word only for the exceptions (booked out, almost full),
quiet words for the rest. A page to read has no grips: its columns and its
side column keep a width `{ fixed }`. On the phone each event is a row of two
lines with its seats. A `Pane side` holds the visit and only what the table
does not say: free places today as one meter, the way in as `Facts`, and
access as a `Section` of its own (good news is no notice). The status row
names its reference ("Until Sunday"), so its chips count the rows the list
shows. Seats read one way everywhere: free seats in words beside the meter of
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
