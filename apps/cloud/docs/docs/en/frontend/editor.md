---
title: Write with the editor package
navTitle: Editor package
section: Frontend
order: 885
description: Place an editor, a toolbar, a bubble menu, and a slash menu on one shared editor state with @k2b/editor.
tags: [editor, markdown, toolbar, slash-menu]
updated: 2027-01-02
---

# Write with the editor package

`@k2b/editor` is a standalone SolidJS package for Markdown writing. It builds
on the [text editor](/ui/text-editor) from `@k2b/ui` and adds building blocks
that an application places where it wants them:

- `<Editor>`: the writing surface;
- `<Toolbar>`: a formatting toolbar, anywhere on the page, optionally with
  live dictation;
- `<BubbleMenu>`: a compact menu at selected text;
- `<SlashMenu>`: actions that open when a person types `/`.

All of them read and change one shared state from `createEditor()`. There is no
second document model: the state is CodeMirror's. The package does not depend
on `@k2b/cloud`, so any SolidJS application can use it.

## Place the building blocks

Create the handle once per editor and pass it to every building block:

```tsx
import { BubbleMenu, Editor, SlashMenu, Toolbar, createEditor, markdownActions } from "@k2b/editor";

export function NoteEditor(props: { initial: string; locale: string }) {
  const editor = createEditor();
  const actions = markdownActions(editor, props.locale);
  return (
    <>
      <Toolbar
        editor={editor}
        groups={[
          { items: [actions.bold, actions.italic, actions.strikethrough] },
          { items: [actions.bulletList, actions.numberedList] },
        ]}
      />
      <Editor editor={editor} label="Note" initialValue={props.initial} maxLength={2_097_152} toolbar={false} />
      <BubbleMenu editor={editor} groups={[[actions.bold, actions.italic, actions.code, actions.link]]} />
      <SlashMenu editor={editor} actions={[]} />
    </>
  );
}
```

`<Editor>` accepts every `TextEditor` prop, such as `presentation`, `host`,
`extensions`, and `onChange`. Pass `toolbar={false}` when you place your own
`<Toolbar>`. A host that mounts `TextEditor` itself adds `editor.extension()`
to its `extensions`, calls `editor.attach(controller.view, { controller, controls })`
from `onReady`, and calls `editor.detach(view)` when it unmounts.

## Describe actions as data

An action is a plain object:

| Field | Meaning |
| --- | --- |
| `id` | Stable identity, the same in every locale. |
| `icon` | Tabler icon class without `ti `, such as `ti-bold`. |
| `label` | Accessible name and tooltip, already in the reader's language. |
| `shortcut` | CodeMirror key spec, such as `Mod-b`. Places show it; the application's keymap binds it. |
| `run(view)` | The command. It may return a promise, for example after a picker. |
| `isActive(state)` | Pressed state of a toggle. |
| `isEnabled(state)` | `false` greys the action out and ignores presses. |

Each place has its own list, so the toolbar can show more than the bubble menu.
`markdownActions(editor, locale)` returns ready actions for bold, italic,
strikethrough, inline code, link, headings, lists, quote, code block, and table.
In a focused table cell, the inline formats apply to the cell and the block
formats are off. Applications add their own actions next to them.

`editor.run(action)` keeps an action's edits apart from the surrounding typing
in the undo history, also when it waits for a picker, and returns focus to the
editor. An action that should undo at once dispatches one transaction. Disabled
actions do nothing, and every action is off in a read-only editor.
`asUndoStep(view, run)` gives the same boundary to commands that run outside a
place, such as a keymap.

## Add the toolbar and the menus

`<Toolbar>` takes groups of items separated by a line. An item is an action, a
`{ kind: "menu" }` with sections of actions behind one icon, or a
`{ kind: "custom", render }` control for things such as a style picker. `start`
and `end` hold controls before and after the actions, such as navigation or a
sync status. Each action in a menu has one row with its keyboard shortcut on
the left. Pressing a control keeps focus and selection in the editor. With
`liftAboveKeyboard`, the toolbar rises to the top edge of a phone keyboard while
the editor has focus. With `mainClass`, `start`, the actions, and dictation share
one wrapper with that class and `end` stands beside it, so a host can draw them
as two floating pills at the edges of its column (as Notebooks does; see
[Layers and shadows](/en/ui/surfaces/elevation)).

`<BubbleMenu>` opens at a selection once it settles, not while a pointer still
drags it. It stays open while focus moves between the text and the menu. Escape,
a collapsed selection, or leaving both closes it. After Escape it stays closed
for that selection, also while collaborators edit around it; a new selection
opens it again. On
touch screens it sits below the selection, where the system's own menu does not
cover it. Children after the actions hold extra controls, such as **Comment**.

`<SlashMenu>` opens when a person types `/` at the start of a line or after a
space, outside fenced, indented and inline code. Exact names and aliases come
first, then fuzzy matches. If a command has no matches, pressing Backspace
until the command matches again brings the suggestions back. A slash action
adds `name`, optional `aliases`, `description`, and `params`: with
`params: /^(\d+)x(\d+)$/`, typing `/table2x4` passes the match to `run`. A
block action typed after text starts on a new line; set `inline: true` to
insert at the caret instead. Actions with a `group` stand under its heading
until the person types; keep the actions of one group together in the list.

The menu is part of the editor's state: it opens and filters in the same update
as the key, and an Enter right after the last letter picks the match. A pointer
picks when it is released. One undo takes back what the action did together with
the typed `/name`, so the line is as it was before the `/`. In a shared text,
the table host's `groupUndo` joins them (see below). An action that changes the
text more than once should use one transaction.

An entry with `items` instead of `run` is a step, such as the languages of a
code block. It needs a `backLabel` for the button that leads back. Enter or the
right arrow opens it, Escape or the left arrow leads back. Going back removes
what the person typed after the `/`, so all entries show again with the step
chosen. Typing finds its items from the first step too.

Completions for what is typed without a `/`, such as links or tags, go into
`sources`, because CodeMirror shows one completion popup per editor. A source
that throws drops only its own options. Inside the cells of a table
grid, the popup and its keys work the same way; pass `isEnabled` on actions
that would break a table row. Formula and column suggestions come from
`tableFormulaCompletionSource` and `tableColumnCompletionSource` in
`@k2b/editor/markdown`.

## Place it in a v2 screen

Inside a `.k2-ui` scope the toolbar follows UI v2 by itself: it is as high as a
v2 bar (40 px), its buttons have the v2 hit area (28 px) and icon size (16 px),
and the glyph of its first button stands on the v2 text edge (20 px, 16 px on a
phone). The same holds for the toolbar of `MarkdownEditor` from `@k2b/ui`.
Put the editor in a `Canvas` and use `variant="embedded"` on
`MarkdownEditor`, so it draws no frame beside the lines of the pane. Give the
text column of `<Editor>` the edge with `padding-inline: var(--k2-edge)`.

This needs the v2 stylesheet of `@k2b/ui` (`@k2b/ui/v2.css`), which Cloud's
stylesheet loads. Inside `.k2-ui` the toolbar's height, padding and button size
come from v2, so a host's classes on the toolbar cannot change them.

The bubble menu, the slash menu, and the toolbar's menus still open with the
v1 look, because they open outside the v2 scope.

## Load the editor only to edit

A form that shows Markdown, such as a skill's instructions in a settings
dialog, often stays unchanged. `MarkdownField` from `@k2b/editor/field` shows
the text formatted and loads the editor only when a person starts to edit. Its
entry imports only `Prose` from `@k2b/ui/v2` and the field's own words, so the
page carries almost nothing of the editor until then. A bundle test pins this.

```tsx
import { MarkdownField } from "@k2b/editor/field";
import "@k2b/editor/field.css";

<MarkdownField label="Instructions" value={instructions()} onChange={setInstructions} rows={8} />;
```

- **Reading.** The first picture, also the server's, is the Markdown as
  `Prose` in a frame as high as the editor will be, with the formatting bar
  as the editor draws it: the field looks live, not switched off. The text is
  the field, a textbox named after `label` ("Instructions"), and keeps its
  words and structure for assistive technology. An empty field shows its
  `placeholder` in the tone of every v2 field.
- **Starting to edit.** The text's focus (<kbd>Tab</kbd>) or a click in it
  (also on a link, which then does not open) starts editing in the same
  place. While the editor's code loads, the Markdown stands in a plain
  textarea of the same height, type, and scroll position, and the bar says
  "Loading editor …". The person can type at once, and no key is lost: it is
  a field like any other. Typing, composition, `maxLength`, and a new `value`
  from the host work as usual, and `onChange` reports each change, so a form
  counts it. The
  editor takes its place with its text and selection once its code is there
  and no composition runs, scrolled as the text was. A click puts the caret
  at the words clicked when they stand only once in the Markdown; otherwise
  (and from <kbd>Tab</kbd>) at the end of the text. The editor takes the focus
  only if the textarea had it.
- **No jump.** The frame, the bar (40 px), and the text area (`rows` lines of
  22 px) keep their height in every state, and each format in the bar keeps
  its place and tone when the editor comes. On a phone the text is 16 px in
  every state, as in every field there, so the phone does not zoom in. The editor writes in the type of
  `Prose`, and every block stays where it was read.
- **A failed load.** The bar says "Not loaded" with "Try again"; the text
  stays in the textarea, where the person can go on writing. On a phone, the formats leave the bar to these words.
  The retry loads the code again.

The editor's code loads once per page and serves every field on it. It starts
loading when the pointer or the focus comes to a field, so the textarea is
seldom seen; the page's first load does not carry it. The field
is controlled: a new `value` from the host, such as after "Discard", reaches
an open editor, and the editor does not report it back. `disabled` shows the
text only (a read-only textbox): the editor does not load, and an open editor
takes no more input. `placeholder` is what an empty field says, and `maxLength` limits the text
(100,000 characters by default), also while the editor loads. `onSubmit` makes
<kbd>Ctrl</kbd> or <kbd>Cmd</kbd> with <kbd>Enter</kbd> send the text, such as
a comment, in the editor and in the textarea while the editor loads;
<kbd>Enter</kbd> alone still starts a new line. The field reads its words in the locale of the surrounding
`LocaleProvider`, in English and German.

### Growing fields and inline editing

Use `rows` for the minimum height and `maxRows` for the height at which
the text starts scrolling. Without `maxRows`, the standard field keeps its
fixed height. For comments, `send` puts an arrow in the lower right corner.
It reserves a column for the arrow beside the text and scrollbar. It replaces
both the toolbar and the `actions` row.

```tsx
<MarkdownField
  label="Comment"
  value={draft()}
  onChange={setDraft}
  rows={2}
  maxRows={10}
  send={{ label: "Post comment", busy: posting() }}
  onSubmit={post}
/>
```

The arrow and the keyboard shortcut both call `onSubmit`. They do nothing
when the text is blank, the field or `send.disabled` is set to disabled,
or `send.busy` is true. While busy, a spinner takes the arrow's place.

Use `quiet` for a description edited in place. It starts at one line by
default and grows with the text without an internal scrollbar, even with
`maxRows`. A thin outline appears on focus. Formatting shortcuts work
without a toolbar. Escape blurs the field. To save on leaving, handle
`onBlur`. The switch from the temporary textarea to the editor does not
count as leaving. `onBlur` also runs when the field is removed while it has
the focus, and it does not run when the page goes. See
[Save a text when the person leaves it](/en/docs/frontend/browser-clients-and-mutations#save-a-text-when-the-person-leaves-it). In either compact layout, a failed editor load offers
a retry below the field.

### Custom actions

For short comments, `actions` replaces the formatting bar with a row of
actions below the text. The function receives `insert(text)`, which replaces
the selection and returns focus to the text. In a field that is still in
reading mode it appends the text and starts editing. The same length limit
and read-only state apply while the editor loads. A failed load still offers
a retry. The application supplies the labels and decides what sending does.

```tsx
<MarkdownField
  label="Comment"
  value={draft()}
  onChange={setDraft}
  rows={2}
  onSubmit={send}
  actions={(insert) => (
    <>
      <Button variant="ghost" icon="at" label="Insert @" onClick={() => insert("@")} />
      <Button variant="primary" icon="arrow-up" label="Send" disabled={!draft().trim()} onClick={send} />
    </>
  )}
/>
```

The field needs the v2 stylesheet of `@k2b/ui` (`@k2b/ui/v2.css`), its text
editor styles (`@k2b/ui/styles.css`), the Tabler icons
(`@k2b/ui/icons/tabler.css`), and `@k2b/editor/field.css`. A Cloud page has
all but the last; an application imports `@k2b/editor/field.css` in its own
stylesheet, as Spaces does (Mail does the same with
`@k2b/editor/composer.css`).

## Frame a message being written

`Composer` from `@k2b/editor/composer` is the frame of a message: a head line,
labelled rows, the text and a foot with tools and the send action. The
application supplies every part and puts its editor in `children`. It imports
`@k2b/editor/composer.css`, on the v2 tokens, inside a v2 scope.

- `variant="card"` (the default) stands as a card. `variant="band"` is a band of
  its column that grows with its text.
- `variant="fill"` takes the whole box it stands in, such as a window. It has no
  frame of its own. The rows and the foot keep their place, and only the text
  scrolls between them. Below 600 px of its own width, the foot's tools show
  their symbol alone. If the tools and the send action still do not fit one
  row, the send action and the status move to a second row at its end. The
  send action is never cut.
- `fields` are labelled rows between the head and the text, such as "Von", "An"
  and "Betreff". Each row has a `label`, a `value` and an optional `end`, such
  as Cc and Bcc. All labels stand in one column, and all values start on one
  edge.
- In a band or a fill, a click in the room around the text calls `onWrite`.
  Editable text and controls take their own clicks.
- In a band the text shows no focus ring. The caret shows the focus, and a ring
  would draw a box inside the band. Every control keeps its own ring.
- At rest, without `children`, a composer shows its head, the room it will
  write in, the signature and the foot, so starting moves nothing. With
  `rest="line"` it rests as one line instead: `head`, the hint text
  (`placeholder`) and `headEnd`. In a band the line is 54 px high and the hint
  text has the band's text size. The hint text takes the free room of the line, and a
  click or Enter on it calls `onStart`. The fields, the signature, the tools and
  the actions wait. Mail's reply rests this way, with "Reply all" and
  "Forward" in `headEnd`. Once writing starts, the application drops `rest`,
  and the composer opens where the line stood.

## Dictate into the note

Pass `dictation={{ source }}` to `<Toolbar>` to add **Dictate** as the first
control after the action row, so it never scrolls away on a phone. A Cloud
application passes `createLiveDictationSource({ app })` from
`@k2b/cloud/ai/browser`; any other source that follows the
[dictation contract](/en/ui/input/dictation) works the same way. Without a
source there is no microphone.

While dictation runs and while it finishes, the dictation bar stands in for
the action row in the same line; on a phone it fills the line. Words go into
the document at the caret position where dictation started, as typed text
does. In a shared note, others see them at once, and they last as long as the
host saves typed text. The mark moves along with local and remote edits, so
the person can type elsewhere meanwhile. **Discard** removes exactly the
dictated ranges in one step, including what the person typed inside them.
Undo groups dictated words as it groups typing; dictation is kept apart from
the edits before and after it.

A host with its own controls uses `dictationTarget(editor)` with
`createDictation()`, `DictationButton`, and `DictationBar` from `@k2b/ui`.

## Add extensions later

`editor.use(extension)` adds an extension to the view, also before it mounts.
A function is tracked: when its value changes, only its own slot is
reconfigured, one microtask later. A factory may therefore read signals that
change while the editor updates, such as a document store written by the Yjs
binding. The slot leaves the view when the calling owner is disposed. The
building blocks use the same mechanism, so a menu that unmounts takes its
extension with it.

## Write together

`@k2b/editor/collab` adds collaborative editing on Yjs. Install `yjs`,
`y-protocols`, and `y-codemirror.next` next to the package; the root export
does not need them.

```tsx
import { collab } from "@k2b/editor/collab";

const text = doc.getText("text");
const undoManager = new Y.UndoManager(text);

<Editor
  editor={editor}
  label="Note"
  initialValue={text.toString()}
  maxLength={2_097_152}
  extensions={collab({ text, undoManager, awareness })}
  host={{ undo: () => undoManager.undo(), redo: () => undoManager.redo(), boundary: () => undoManager.stopCapturing() }}
/>;
```

`collab({ text, undoManager, awareness })` binds the view to the shared
`Y.Text`, keeps CodeMirror's history boundaries in the Yjs undo stack, and
draws the other writers' cursors. Every action run through `editor.run` stays
one undo step. The editor writes its own cursor into the awareness state as
`cursor: { anchor, head }`, relative positions from
`Y.relativePositionToJSON`, sets it to `null` while focus is in a field outside
the editor, and writes the current selection again when focus returns. It reads `user.name`
and `user.color` of the others. An application that checks presence on its server keeps exactly these
fields.

The transport stays in the application: the WebSocket or another provider,
reconnecting, and confirming updates. The parts are also exported alone:
`isolateYjsHistory(undoManager)` for a host that binds Yjs itself,
`remoteCursors(text, awareness)`, and `steadyPress`.

`steadyPress` keeps a click a click when the text moves below the pressed mouse
button, such as when somebody adds a line above. Without it, one more pixel
would select everything in between, and the next letter would replace it.
`createEditor()` and `collab()` include it. Add it yourself to a `TextEditor`
from `@k2b/ui` that uses neither.

## Locale

The package's own texts, such as the toolbar's accessible name, come from its
English and German catalogs. They follow the locale that `LocaleProvider` from
`@k2b/ui` sets; actions carry labels from the application.

## Compose Markdown extensions

Import the package stylesheet in the host's Tailwind stylesheet so widget
utilities and the completion palette are included:

```css
@import "@k2b/editor/styles.css";
```

Import optional Markdown extensions from `@k2b/editor/markdown`. Add them to
`editor.use()` or the CodeMirror view that the application already owns. The
package has no import side effects apart from its stylesheet, so a bundler
leaves out what the host does not import, such as Mermaid or KaTeX. Code
languages in fenced blocks load when a block of that language first appears:

```ts
import {
  basicExtensions, codeFontExtension, initialMarkdownDecorationRefreshExtension,
  markdownExtension, markupExtension, pointerSelectionMarkdownRefreshExtension,
} from "@k2b/editor/markdown";

editor.use([
  basicExtensions(), markdownExtension(), markupExtension(), codeFontExtension(),
  initialMarkdownDecorationRefreshExtension(), pointerSelectionMarkdownRefreshExtension(),
]);
```

`markdownExtension()` always reads the part of the text that is on the screen to
its end, also after the computer stood still meanwhile. So a diagram or a picture
never keeps showing its source until the next edit.

The subpath includes lists and list commands, display ligatures, marks,
subscript and superscript, notices, named data blocks, images, links, math,
Mermaid, completions, themes, and scroll helpers. The Markdown parsers are also
available to render the same source outside an editor. Extensions preserve the
source text; editing a rendered block reveals its Markdown, once the person acts
in the focused editor: a press, a key that moves the caret, typing, deleting, or
undo. Focus alone reveals nothing, so a note that the application focuses when
it opens shows no `#` before its title, like its server render, and neither does
focus that returns from a dialog or another window. The block last edited
renders again when focus moves elsewhere. A control that moves the selection
into a block's source for the person, also in a read-only editor that cannot
take focus, adds `placeMarkdownCaret.of()` to its transaction. The math extension expects the
host to load KaTeX’s stylesheet and fonts.

Block previews, data blocks, diagrams, and formulas on lines of their own show
their source only while the caret stands in it or at its edge, or a selection
reaches into it. A selection that begins further up than the line right above
shows the source as soon as it ends at the block. Any other selection that only
touches an edge shows the source of a formula or a data block, and leaves the
other blocks drawn. A selection within the one line above the block never shows
the source. A click on or beside such a block leaves the caret and the focus where they are,
and the arrow keys go on to the next text that is visible, so nothing moves. The
button `</>` in the block opens the source; the same button or **Esc** closes it
and returns the caret to the text beside the block. Where a key such as **Esc**,
then **Tab** leaves the text, **Tab** goes from the line right above a block to
this button, and **Shift+Tab** from the line right below. For a reader it is the
line of their last click. Where the note has no text on that side, an arrow key
goes to the edge of the block and opens it. These
extensions only decide where a press and a key put the caret, the selection, or
the focus. They never change an edit, and an edit beside a block gives the same
text as in the source.

On iOS, CodeMirror uses the browser's native highlight for the main selection
and draws selection handles. Other selections keep their editor highlights.

| Extension | Application options |
| --- | --- |
| `listsExtension`, `ligaturesExtension` | `excludedRanges(markdown)` returns source spans that stay literal, such as application directives. |
| `listCommandsExtension` | The same `excludedRanges`, plus `isRemoteTransaction(transaction)` to prevent automatic number repairs on collaboration updates. Supply the same range callback to lists and commands. |
| `imageExtension`, `linksExtension` | `resolveUrl(kind, ref)` resolves application schemes. `openImage(image, url, label)` and `openLink(url, ref, label)` keep previews and navigation in the host. Without callbacks, links use document navigation and images open their URL in a new tab. Unresolved custom schemes stay source. For an image, `resolveUrl` may return a `blob:` URL, such as one for an image stored in the browser; a `blob:` URL written into the text itself stays source. |
| `imageExtension` | `foreignImagesAsLinks: true` renders images from other origins as links without fetching them. The default renders images as before. |
| `imageExtension` | `loadedImage(url)` returns an `<img>` element that the host has already loaded from this resolved URL, or found missing. The editor shows that element, so the image stands in its first frame. Return each element once. |
| `mermaidExtension` | Required `configuration({ dark })` returns a Mermaid configuration. Optional `title(markdown)` names fullscreen views and exports; `locale` sets the detached preview's locale. Rendering is serialized, and cached results are separated by configuration callback and theme. |
| `infoBlocksExtension` | Pass the current locale for the names of untitled info blocks. An optional second argument `{ html(body, source, from), connect(body) }` draws the application's own references in the body. The trimmed Markdown in `source` starts at offset `from` in the document; for a block in the form of a quote, its `>` signs are spaces there. |
| `dataBlocksExtension`, `katexExtension` | Pass the current locale for the name of a block and its button. Without it, the page's `lang` decides. |
| `namedBlocksExtension` | No options. The anchor line `@name` above a table, list, or other named block reads as a quiet label `name` until the caret enters that line. Data block anchors stay with `dataBlocksExtension` when the host adds it; without it they get the same label. |

`literalMarkdownLines(markdown)` leaves out the first line of a `> [!word]`
block, as it does for `:::note`, so a scan of source lines finds where a block
starts.

For application directive ranges, the subpath exports `extractDataBlocks` and
`extractNotebookDirectiveRanges`. The latter scans `query`, `toc`, `chart`, and
`map` source geometry; query validation, data access, and chart rendering stay
with the application.

`customLightInit`, `customDarkInit`, `rawLightInit`, and `rawDarkInit` use
`--editor-measure` for the content width, defaulting to the available width.
Set this variable on the editor or an ancestor to match the host's reading
column. The themes retain their CodeMirror selectors, so host styles for
comments and document layout can still target the editor.

Source parsers also have direct `@k2b/editor/markdown/lib/*` entry points,
so server and CLI consumers can load them without the editor widgets.

The preview helpers `inline-syntax`, `math-syntax`, `fade-scroll-margins`,
`mermaid-render`, `mermaid-viewport`, and `urls` also have direct imports
under `@k2b/editor/markdown/` to keep read-only previews and print independent
of the full extension set.

### Draw the first view on the server

`renderStaticRows(state, end)` from `@k2b/editor/markdown` draws a CodeMirror
state as HTML without a browser. It uses the same decorations as the editor, so
the text does not move when the editor takes its place. Each row carries its
source line in `data-line`. The result ends before the first widget that only a
browser can draw.

Build the state with the same extensions as the editor. View plugins draw
nothing on a server, so add `staticHighlighting(classes)`, `staticLigatures()`
and `staticTables(options)` in their place. A widget of the application extends
`HtmlWidget`: its `html()` returns one element as a string, and `connect()` adds
the handlers in the browser. Pass every value from the text through
`escapeHtml()`.

Bound the text before you draw it. The first screens are enough, however long
the document is.

### Count what the text shows

`drawnParts(state)` returns the links, files and tasks that the editor draws of
a text, in their order, also those far below the visible part. Each entry has
its place in the text, a link its address, and a task whether it is done. Build
the state with `staticState(doc, extensions)`, with the extensions that draw or
cover such a part. A link inside code or a formula is not drawn, so it is not in
the list. Pass the whole text: its cost grows with the length of the text.
A link around a picture stays text, and only the picture is drawn. Add
`linkedPicturesExtension(urls)` to this state to list the link too.
On a server, import both and the extensions from `@k2b/editor/markdown/static`.
It leaves out the previews, which need the build of a page.

To ask only about one place of a long text, draw the piece around it:
`textPieces(text, covers)` returns a function that takes a place and returns the
paragraph, the table row or the list item there, or `null` inside code and HTML.
`covers` are the ranges of blocks that show something else in place of their
text. The piece shows at this place what the whole text shows, except a link
whose address stands elsewhere under a word, as in `[the plan][p]`.

A widget of the application that draws a link, a file or a box says so in its
`drawn()`. A widget without it counts as drawing none.

### Draw diagrams ahead of an editor

An editor that replaces another one should show its diagrams from its first
frame. Call `drawDiagramsAhead(text, options)` from `@k2b/editor/markdown` with
the same `configuration` as `mermaidExtension()`, and mount the editor when the
promise settles. For a long text, pass the lines that show first as a third
argument, `{ from, to }`, counted from 1. For a diagram that cannot be drawn, the
editor shows the error from its first frame. Load the colors of code in the same way with
`loadCodeLanguages(text)`.

## Keep a note in context

Notebooks offers Edit and Book. Book sends the article, navigation, and chapter
links as HTML. A saved read-only preference opens Book. Locked documents,
existing read-only links and links to comments can still open a protected
editor. A presentation choice never changes access.

In Edit, use Alt + Up or Down to move a paragraph, list item or section.
Use Control + Shift + D (Command + Shift + D on a Mac) to duplicate it. A heading
moves with its subsections. Collapsing a heading affects only this editor.
Paste a web address over selected prose to keep the selection as its label.
Paste as plain text to replace the words with the address instead.

Type `[[` to look up a note. Arrow keys move the selection. Enter inserts
the link and leaves the caret after it. Hover over the link, focus it in Book
or press F2 inside the link in Edit to read an excerpt. Escape closes it.
The active link alone requests a saved excerpt from
`GET /api/notebooks/:id/notes/:noteId/excerpt`. An optional `anchor` names
the Book heading, including the `heading-` prefix. The response contains
`title`, a nullable `section` and plain `text`. The endpoint checks access
to the notebook and membership of the note before returning content.

For a custom host, `editListItem(-1 | 1 | "duplicate")` from
`@k2b/editor/markdown` returns the CodeMirror command for a list item and
its nested content. `tablesIn(state)` from `@k2b/ui/text-editor` shares a
table parse across extensions for the same immutable document. Treat its
result as read-only.

## Formulas and charts

`@k2b/editor/formula` exports the table formula evaluator, including
`evaluateFormula`, `evaluateTableCell`, and their context and result types. It
runs in the browser and on the server and loads no renderer. It reads the
table's header and cell strings; the caller owns presentation.

Calculations read a decimal comma and a decimal point, thousands separators, a
currency, a percent sign and a unit. A single dot or comma before exactly
three digits, as in `1.234`, follows the other numbers in its column, or else
in the rest of the table; without such a number, a dot is a decimal point and
a comma is an error. If those numbers disagree, both are errors. Pass a new
`rows` array when a cell changes, because this is worked out once per array.

A cell that holds a number the evaluator cannot read for certain gives a
`NON_NUMERIC` error, never a partial number. Its `unread` field has the cell's
text, column name and body row. `formulaErrorText(source, error)` is the text
for the failed cell; put the full message into its title.

A formula names columns by title and cells by address, such as `B4`, `D2:D5`,
`E` and `E:E`. A title wins over an address. The first row below the header is
row 2. A formula has limits for its length, its depth, the size of a range and
the amount of reading in one table. Beyond a limit the result is an error.

The operator `&` and the function `JOIN` write what the page shows for a value.
Pass two fields in the context, so that the text matches your page: `locale`
is the language of calculated numbers, and `showCell(typed, isTitle)` returns
the text a person reads in a typed cell or title, such as `Oak` for `**Oak**`.
`textOfHtml(html)` returns that text from the HTML you draw. Pass one
`showCell` function per table, because the results are kept for it. Without the
two fields, numbers have a decimal point and a typed cell counts as typed. Show
a result with `formatValue(value, locale)`. `evaluatePrettyTable`,
`renderPrettyTableHtml` and the editor extensions do all of this themselves;
if your `renderInline` returns HTML with placeholders, also pass `textOf`,
which returns the text of that HTML.

`@k2b/editor/formula-references` keeps formulas on their cells while a table
changes. It has no user interface and runs in the browser and on the server.
`moveTableFormulas(table, step)` takes a parsed table from
`@k2b/ui/text-editor/model` and one `TableStep`: an insertion, a removal, a
move or a sorting of rows or columns. It returns the edits in the text before
the step. `renameTableColumn(table, column, { title, start, shown })` returns
the edits after one person has changed the title of a column: `title` is what it
was before, `start` the table at that moment, and `shown` every title since.

An editor with formulas passes the `formulas` of
`createNotebookTablePresentation` to its table host, next to `renderCell`. The
grid then calls them for its own actions, and formulas take over a new title
when the person who changed it leaves the cell. Pass `groupUndo` too when the
undo steps are in Yjs: it opens an undo step and returns the function that
closes it, so one undo takes back the title and the formulas. For a plain
`UndoManager` that is `groupUndoSteps(undoManager)` from `@k2b/editor/collab`.
Without `formulas`, as in Mail, the text of the other cells stays as it is. A server that plans table actions for a
shared document passes the same function, see
[formulas in shared tables](/en/docs/data/shared-text-table-actions#keep-formulas-on-their-cells).

An editor in which several people write also passes `withoutUndo` to its table
host. When somebody moves a cell while another person types in it, the grid takes
the last letters along to the new place. The grid does this inside
`withoutUndo`, so that a later undo leaves the word in one piece. For a plain
`UndoManager` it is `(change) => withoutUndoStep(undoManager, change)` from
`@k2b/editor/collab`.

Pass `isUndoing` too when the undo steps are in Yjs. It returns `true` only
while an undo or a redo of this person changes the text. While a server still
works on that step, it returns `false`, because a change that arrives then comes
from somebody else. When an undo takes away the chosen cell, the next key in the
table goes on from where that cell was. Without `isUndoing`, the editor can
choose no cell after such an undo. The next word then comes back to copy, and no
text is lost. The provider of a shared text has `isUndoing()`, and for a plain
`UndoManager` it is `() => undoManager.undoing || undoManager.redoing`.

`@k2b/editor/chart-schema` exports the same portable chart schemas and types
without loading renderers. Use it for server validation and generated contracts.

`@k2b/editor/charts` exports portable chart types, `chartSchema`, and rendering
helpers such as `chartRenderOptions`, `chartRows`, and `chartTable`. Install the
`zod` peer dependency alongside the package. The schema
accepts application chart data without AI size limits. Cloud keeps its AI
validation and limits and continues to export its existing formula and chart APIs.

```ts
import { evaluateFormula } from "@k2b/editor/formula";
import { chartSchema, chartTable } from "@k2b/editor/charts";

const result = evaluateFormula("=SUM(Value)", {
  headers: ["Value"], rows: [["2"], ["3"], ["=SUM(Value)"]], currentRow: 2, currentCol: 0,
});
const chart = chartSchema().parse({ kind: "stat", title: "Total", value: 5 });
const table = chartTable(chart, "en");
```

For CodeMirror table presentation, use `tablesExtension` or
`createNotebookTablePresentation` from `@k2b/editor/markdown`. With the
latter, a formula error shows as one flat chip in its cell. While the cell is
edited, its result or its error with a suggestion appears right below the
cell, wraps, is never cut by the table's scroll area, and describes the cell
to screen readers. Supply
`resolveUrl(kind, ref)` for host note and tag routes. `createBlockPreviews`
uses a host `load` callback for previews; `localChartPreviews` can implement that
callback for charts over named tables in the same document, including formulas,
without a server. Pass the chart schema, limits, locale, and diagnostic messages
from the host. If your tables have their own `renderInline` or `textOf`, pass
them in the chart options too: a chart then shows the text that `&` and `JOIN`
write in the table. Cross-document queries and subscriptions remain host-owned.
