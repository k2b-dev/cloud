# TextEditor

`TextEditor` edits Markdown in a formatted view with directly editable table
cells. Use it when a text field needs tables or a CodeMirror collaboration
extension.

## Use TextEditor

Use the formatted view for editing prose and tables together. Choose
`mode="plain"` for text without Markdown formatting, or `mode="source"` when
the person needs the complete Markdown source. The application owns saving.
`onChange` reports edits; it does not mean the server has saved them. Pass an
honest `status` to show save or connection state.

## Import

Import this optional entry point in the editor's browser module. It keeps
CodeMirror out of pages that use other UI components. Load that module when
the editor is needed.

```tsx
import { TextEditor } from "@k2b/ui/text-editor";
```

## Example

```tsx
import { TextEditor } from "@k2b/ui/text-editor";

<TextEditor
  label="Message"
  initialValue="Hello"
  maxLength={2_097_152}
  onChange={(markdown) => saveDraft(markdown)}
/>;
```

## Edit text and tables

The toolbar formats text and inserts links, lists, quotes, rules and tables.
Numbered lists count up across the selected lines and continue a numbered list
immediately above them.
It has no Formatted/Markdown switch: people edit formatted. Only a source view,
set through `mode="source"` or opened by **Check Markdown**, shows a switch
back to the formatted view. Neither view rewrites the document.
`mode="plain"` shows unformatted text.

One click selects a table cell, and typing replaces its content. A second
click, a double click, Enter or F2 opens the cell with the caret in its text.
These keys work in a table:

| Key | Cell selected | Typing over a cell | Cell open |
| --- | --- | --- | --- |
| Arrow keys | Next cell; from the first or last row into the text | Finish and go to the next cell | Move in the text |
| Shift+Arrow | Select several cells | Select letters | Select letters |
| Ctrl/⌘+Arrow | Edge of the table | Move in the text | Move in the text |
| Home, End | First or last cell of the row | Move in the text | Move in the text |
| Tab, Shift+Tab | Next or previous cell | Finish and go on | Finish and go on |
| Enter | Open the cell | Finish and go down | Finish and go down |
| Delete, Backspace | Empty the selected cells | Delete a letter | Delete a letter |
| Ctrl/⌘+A | Select the table | Select the text | Select the text |
| Escape | Go to the text below the table | Bring the old content back | Bring the old content back |

Tab from the last cell adds a row, above a row of totals. Dragging also selects
several cells. Copy, cut, paste and Delete work on all of them. Copied cells
hold their text for a spreadsheet and keep their formulas for a table in the
editor. A paste that is larger than the table adds rows and columns. Writing in
one cell is one undo step. Bold, italic and the other inline formats apply to
the whole content of the selected cells, or to the letters selected in an open
cell. Escape keeps what somebody else wrote in the cell meanwhile.
An open cell is open again after undo, a search or a menu of the toolbar.

What a person types stays with its cell when its row or column moves, also when
somebody else moves it, once or several times. The editor follows a cell only
while it is certain which one it is. Otherwise `onRecovery` receives the whole
text a moment after the last letter, and `onError` receives `cellRemoved`. This
happens when:

- somebody deletes the cell, its row, its column or its table;
- rows and columns move in one single change, so nothing around the cell stays;
- somebody writes in the same row or column in the change that moves it, or in
  the cell itself while the person's last letters are on their way;
- the cells around it are empty, so nothing tells its new place from another one;
- several moves meet while the last letters are on their way, and some of them do
  not reach the cell;
- the part of the editor that loads later is not there yet. Then the last letters
  can also stay beside the text of a neighboring cell.

In all these cases, only letters that this person typed leave the note. The
words that the cell held before stay there, and so does what others wrote in it.
If the editor does not know which letters are theirs, for example after an undo,
it takes out nothing. The text then stands in the note and in `onRecovery`.

When several moves overlap with letters on their way, the server can copy a part
of them into another place before the rest arrives. The editor takes such parts
out where it knows them. If it cannot place every letter, `onRecovery` receives
the whole text, and parts of it can stay in the table. The message says so.

When the text came back, Tab and Enter go on in the table from where the cell
was, so the next word goes into a cell. An arrow key selects the cell that stands
there now. If the table is gone, these keys lead into the text, also when another
table stands next to it. Until the part of the editor that loads later is there,
they can lead to the first cell of a table or to the notice.

The editor never selects a neighboring cell in place of one that is gone. It
moves the selection by itself in two cases, and only if the person has not
pressed or typed anything since:

- after an undo or redo, to the cell that it changed;
- after an action of the menu or a paste that adds a column, to its result;
- after a refused action that had added the selected row or column, to the cell
  beside it.

What a person types while such a paste is on its way to the server waits, and
then goes into the cell where they typed it. If they typed it over a pasted cell,
the paste stays and `onRecovery` receives the text.

A person who had only selected the cell and types nothing gets no message.
Letters that wait for the person's own action go into the cell when the action is
done. They come back in the same way if the editor became read-only.

The cell menu inserts, moves or deletes rows and columns, changes alignment,
toggles the header, copies the table or its Markdown, and deletes the table.
Alt+ArrowUp/ArrowDown moves the active row; Alt+ArrowLeft/ArrowRight moves its
column. An all-empty GFM header is hidden without removing its source cells.
No cell or header carries a menu button. Right-clicking a cell, Shift+F10 or
the context-menu key in a cell, and the toolbar's table button open the whole
menu; it names the row and column, groups row, column, alignment and table
actions, and keeps its cell outlined. A row grip opens only the row and table
actions and marks the row; a column grip opens column, alignment and table
actions and marks the column. Grips sit in gutters outside the grid, left of
each row and above each column, out of the Tab order; showing them never moves
or covers content. Pointer users see them on hover, phones for the focused
cell, with 30 × 44 pixel targets. A press beside an open menu only closes it:
no cell takes focus and nothing is selected or marked. Escape and that press
return focus to the cell the menu came from.
Arrow keys enter a table from the adjacent text line; Tab from prose leaves
the editor instead of entering every cell.
On phones the menu opens as a sheet with two columns of
44-pixel touch targets; it occupies at most 62% of the viewport and scrolls
inside that space. The sheet stays open after moving a row or column. Read-only tables expose only copying,
by right-click and keys, and on phones by a **Copy table** control below the table;
formula previews keep their rendered values when selected.

All cells of a row are as tall as the row, so focus, hover and marks fill the
whole cell. A wide table scrolls sideways under its fixed first column; while
it is scrolled, content fades flat beneath that column and at the right edge
while more follows, never with a shadow. **+ Row** below the grid and the **+**
strip beside it are quieter than the cell text; the strip shows while the table
is hovered, in space that is always reserved. The grid reaches into the host's
margin, never past an ancestor that clips, so cell text lines up with the
paragraphs when the host leaves room for the grip gutter.

**Edit as Markdown** opens only that table's source in its existing space.
**Show as table** returns to the cell at the source caret after confirmation.
Invalid or stale drafts remain editable and copyable. A collaborative host must
authorize structural source changes; ordinary cell edits use its text binding.

Text next to a table stays text: when a person types, pastes or deletes there,
the editor keeps an empty line between the text and the table. That includes a
line that begins with `|`.
`host.tabMovesFocus()` lets a host preserve a personal Tab-for-focus preference.

Paste tab-separated cells from a spreadsheet or an HTML table. The first row
of a new table becomes its header. `maxPasteCells` defaults to 2,000; oversized
pastes are rejected with a visible message. `maxLength` is required and counts
UTF-16 code units. The server must enforce its own limit on merged documents.
Pasted images call `onDroppedImages(count, files)`; the application handles
attaching the available clipboard files. Images referenced only by pasted
HTML contribute to the count but have no local file. Return `true` when the
application attached the images itself, so the hint stays hidden. Otherwise
the editor shows **Add images as attachments**. Supply `onAttachImages` to make
that hint a button opening the application's attachment picker.

HTML paste preserves paragraphs, nested lists and literal Markdown characters
from the copied text. Ordinary lists stay compact; multiple paragraphs within
one item retain their paragraph breaks. The cursor scrolls into view after paste.

The HTML sanitizer, the conversion of pasted tables, and the menu actions and
formats of a table are not in the editor's first part. They start loading when
the page is loaded and shows a table, or when the editor receives focus.
Selecting cells, typing, every key that moves between cells, and a new row at
the end work before that. Until then a second click opens a cell with the caret
at its end.

A paste that arrives before loading finishes follows its original position
through typing and unrelated edits. If its selected text is replaced, the person
moves the selection or focus, or editing becomes unavailable, the editor keeps
the pasted text in its copyable recovery surface, and the person can type on. It does the same if the person
types in the selected cell first, or if anything in the table changes while a
paste waits to go over cells. If loading fails, it does the
same for HTML and for a paste into a table; plain text goes into the prose as it
is. Pasted images without text do not wait. Files in a paste that waits reach
`onDroppedImages` and the `paste` listeners of the page around the editor once,
whatever becomes of the text. A menu action or a format waits as well, and
follows the selected cell when somebody else changes the table
meanwhile. A format goes around what the person types while it waits. The menu
action does not run then. It calls `onError` with `structureFailed`, as both do
if loading fails or the person selects another cell first, and the next attempt
loads again. A row or column that somebody else moves before loading finishes
counts as deleted while a person writes in it: the text comes back through
`onRecovery`.

Pasting code into a fenced,
indented or inline code region preserves the clipboard's plain text, including
indentation and blank lines. HTML-only code and whitespace-preserving editor
clipboards keep their literal spacing; outside code they become fenced blocks.

All cells remain visible when a body row is wider than its header. The editor
shows **Check table** and offers **Complete columns**, also in source mode. Use `onTableCheck` to prevent
an application action, such as sending, until the extra cells are represented
in the header. Two consecutive pipe-framed rows with a missing or damaged
separator also show **Check table**; **Check Markdown** opens the source without
changing its text. Literal pipe-framed paragraphs can be escaped or fenced.
Applications with a controlled mode must handle `onModeChange` so this recovery
choice updates their own view preference. Code blocks, quotes and nested list
tables stay in source form.

## Connect collaboration

Pass CodeMirror bindings through `extensions`. The component has no transport
or Yjs dependency. `initialValue` is read once when mounted; subsequent shared
changes must arrive through the binding, not by replacing a controlled string.

A collaborative host supplies these members in `host`:

- `undo`, `redo` and `boundary` use the binding's history. Structural changes
  call `boundary` before and after the action. Without `undo`, the component
  keeps its own CodeMirror history.
- `structure.available()` reports whether server actions are available. It stays
  `true` while earlier letters or actions wait for their answer.
- Optional `structure.ready()` reports whether the server has confirmed
  everything from before, so that the next action can go out. Without it, the
  editor asks `available()`.
- Optional `structure.answering()` returns `true` only while the update of the
  person's own action reaches the binding. Without it, the editor recognizes the
  action by its result.
- `structure.perform(action, target)` captures stable document anchors
  synchronously from the target's current offsets, then sends the action to
  the server. The editor calls it for one action after the other. Targets include table, row and header-cell offsets. Never send
  bare numeric offsets to a collaborative server: they may target another
  cell after concurrent changes. The server must reject deleted anchors.
  After confirmation, return a `TableFocusTarget` callback to restore the
  caret. It resolves the result's fixed identities against the current binding
  and returns a current `TableTarget`, or `null` if the target no longer exists.
  The editor yields focus to a newer user gesture while the action is pending.
- Optional `structure.replaceSource(target, expected, source, caret)` applies a valid
  per-table Markdown draft through the same anchored server boundary. Capture
  anchors synchronously and compare the exact `expected` source at the server.
  Resolve only after its confirmed update reaches the binding; reject a refused
  or cancelled request. The editor keeps the draft while pending or rejected,
  and preserves it through `onRecovery` if its view is disposed. `caret` names
  the row and column in the draft; return the same focus callback to restore
  that cell after the confirmed replacement. Without this
  method, structural drafts remain local with a visible explanation.

Each table has one input field, which lies over the selected or open cell and
keeps the focus. The cells are only drawn, so an extension must not write into
them. Cell focus does not set CodeMirror's `view.hasFocus`. A collaboration adapter
uses `host.onCellSelection(selection)` to publish the cell's mapped source
selection; `null` means cell editing ended. The adapter then restores its
normal prose focus behavior. Binding `view.state.selection` alone is not
enough for a provider that checks `view.hasFocus`.

Only typing and appending a row run locally with a collaborative host.
Other structure actions call `perform`. The editor does not wait for the answer:
it plans the same edits as the server and shows the table as it will be. The
document itself changes only when the accepted edit arrives through the
collaboration binding, so other people see nothing of the picture. Their own
changes appear in it.

- The person goes on at once, also in the new row or column. What they type and
  further actions wait in order, and each one builds on the one before.
- `undo` and `redo` take back one action or one cell at a time, also before the
  answer. The editor calls `host.undo` when the turn of that step comes.
- If `perform` rejects, the table returns to what the document says. A message
  names the action, gives the reason from the error, and offers **Try again**.
  Everything that was built on a new row or column goes with it, and
  `onRecovery` receives the text from there.
- If the host cannot know whether the server did the action, it rejects with a
  `TableActionRefusal` whose `uncertain` is `true`. Then the message asks the
  person to look at the table, and there is no **Try again**, because that could
  do the action twice.
- Without a connection, the editor refuses an action at once. If the connection
  breaks while an action waits for its turn, it refuses it after three seconds.
  Letters that somebody types without a connection stay on the device, but a picture of
  an action would be lost with the page.
- If an answer takes longer than ten seconds or the connection breaks, letters
  whose cell exists in the document go into it without waiting any longer.

`host.onWaiting(waiting)` tells the host that something waits which is not in the
document yet. Count it as unsaved until `onWaiting(false)`. An engine without the
component passes `onRefused(actions, reason, retry)` to show the message itself.
An absent `structure` host means a standalone local editor.

`host.renderCell(element, raw, table, row, column)` lets the application show
its own cell preview, such as a formula result. It runs outside active editing and refreshes when the table changes;
typing always edits the cell's original Markdown.

## Place a toolbar and menus anywhere

To place a formatting toolbar, a bubble menu at selected text, or a slash menu
apart from the editor, use [`@k2b/editor`](/en/docs/frontend/editor). Its
building blocks share one editor state and describe actions as data; its
`<Editor>` passes every prop here through to this component.

## Keep an application's own presentation and toolbar

The status row above the toolbar appears only while `status` has content or a
table warning shows, so an editor without a status adds no empty row above its
toolbar or content. Keep `status` set across transitions, such as Saving and
Saved, so the row does not come and go.

An application with its own Markdown presentation, such as Notebooks, passes
`presentation` and `toolbar={false}`. `presentation(mode)` replaces the
built-in Markdown language, highlighting, hidden markers and formatting keys
for `formatted` and `source`; return `[]` when the application installs them
through `extensions`. The editor surface then carries no shared text styling.
The table grid, cell menu, **Check table**, notices, paste rules and the
length limit stay shared, so tables look and behave as in every other editor.

With `toolbar={false}`, the editor adds no phone clearance for its floating toolbar.
The application renders its own toolbar and mode
control and passes `mode`. `onReady(editor, controls)` provides the shared
table controls for that toolbar:

- `controls.tableActive()` reports a focused cell in the formatted view.
- `controls.TableMenu({ class, size, position })` renders the shared cell menu
  behind a trigger in the application's style. Place it where the toolbar
  otherwise inserts a table; on phones it opens as a sheet.
- `controls.formatCell(format)` applies bold, italic, strikethrough, inline
  code or a link to the focused cell. An app-specific paired delimiter can be
  passed as `{ marker: "==" }`; its rendering and keyboard binding remain app
  extensions. Empty delimiters, pipes and line breaks are rejected. Disable block formats while a cell has
  focus: they would split the row.
- `controls.notify(message)` shows an application message in the editor's
  notice.

Use `TableSizePicker({ maxRows, maxColumns, onPick, onReady?, disabled? })`
for the insertion control. It opens a pointer grid on desktop and large size
fields in a phone sheet. `onReady(open)` lets a slash command or another menu
open the same picker. Recheck write access when `onPick` runs: access may have
changed while the picker was open.

## Mount an engine in an existing editor

`createTextEditor({ parent, doc, label, host, extensions, presentation, ... })`
returns `{ view, setMode, setReadOnly, setLabel, destroy }`. Call `destroy` on unmount.
The engine routes undo and redo to `host.undo` and `host.redo` and installs no
history of its own; a standalone engine passes CodeMirror's `history()`
through `extensions` and calls its `undo` and `redo` commands. `setMode` also
re-reads `presentation`.
Applications with an existing CodeMirror surface can compose `tableGrid()`
and `tableHost.of(host)` with their other extensions. These exports use the
same cell editing implementation as the component. `tableGridHtml()` returns
the same grid as an HTML string for a server, and `tableCheck()` the text of
the bar that asks for a look at a damaged table. While a document opens, set
`settling` on the host: the grid keeps the room of its controls although the
text cannot be edited yet.

The optional `@k2b/ui/text-editor/model` entry point contains pure table
parsing and minimal text operations for a server action. It does not import
browser UI. Its changes use original source offsets; apply them in one
transaction and reparse before another operation.

## Loading and access

`loading` reserves the text area with a placeholder and blocks editing.
`readOnly` blocks editing and hides the built-in toolbar. Use it for text the person cannot edit.
`locked` is a short pause, such as while the host saves or sends: input waits, while the caret, the focus, a phone
keyboard, and the toolbar stay in place with its controls disabled. A pause never uses `readOnly`, because hiding the
toolbar moves the text and dropping the focus closes a phone keyboard. None of these replaces the application's server
authorization.

The length limit refuses only edits that make an over-limit text longer, so a
text above the limit can still be shortened.

If somebody else removes the cell while a person writes in it, or the length
limit rejects input,
the editor preserves that input in a read-only field for copying. Closing a
notice does not discard it. The person can go on writing meanwhile, and input
that has to be preserved later is added below the first. Only after the length
limit rejected input, editing pauses until the person has copied and dismissed
it, because every further letter would be rejected as well.

`onReady` receives the engine controller after mount. UI labels and inserted column names inherit the
UI locale. Direct engine consumers can supply `textEditorFormatLabels.of({
link, column })` through `extensions` for localized insertion text. Render an identical locale on the server and in the browser.

`repairTables(text, maxLength)` provides insertion-only padding for recognized ragged GFM tables. It counts the required padding before allocating it and returns no changes if it cannot fit the text budget; the damage stays visible. Run it through the owning application's ordered document writer. It leaves valid tables, fenced code, quotes and unrecognized damage unchanged; it does not authorize an action or resolve every form of Markdown damage.

`inspectTableStructure(text)` reports extra body cells and pipe-framed paragraphs
with a missing separator. Applications can use the same predicate before
formatted output; it never rewrites the source. Mail additionally refuses those
states at its shared preview/send renderer. The predicate alone does not replace
server authorization, convergence checks or send ordering.

## Accessibility

Supply a descriptive `label`; the editor uses it as the accessible name of
its text input. Formatting controls have labels, and the source view's switch
back exposes its selected state. Table cells support the keyboard navigation described
above; the context-menu key or Shift+F10 opens the cell menu. The input field
of the table says the column, the row and the content of the selected cell, and
says them again when the selection moves. In a read-only table each cell
announces the menu key through `aria-keyshortcuts`. Tab from prose leaves the editor.

Loading and recovery messages use status regions. Rejected input remains in
a read-only field so the person can copy it before continuing. Keep the
editor's shared focus styles and provide the same actions when composing an
application-owned toolbar.

## Runtime

The server renders a loading surface and, for editable Markdown modes, the
toolbar. CodeMirror mounts in the browser, then `onReady` receives its
controller and shared controls.
`initialValue` seeds that mount once; later changes arrive through the
binding or controller. Unmounting the component destroys its editor. Direct
`createTextEditor` consumers must call `destroy` themselves.

The component inherits the UI locale and light or dark theme. A browser
module can load lazily without loading the editor on other pages. The
sanitizer and the menu actions of a table load on their own, as described above.
