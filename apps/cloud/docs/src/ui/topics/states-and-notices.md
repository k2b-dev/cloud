---
thumbnail: states
---

# States and notices

A useful empty state tells people whether to start, broaden a search, wait or try again. Put it where the content will appear.

## The states of a list

The incoming goods list distinguishes a first delivery from an empty search. Switch the example between empty, filtered, failed and done.

<Example recipe="states" height="440" default="Rows" />

Every state keeps these rules:

- **In place.** The state stands where the rows will stand. The head stays with its title, tabs, search and filters, and a count on a tab stays at 0. A line or a status row that would only say "0 …" goes away, because the state's sentence already says it.
- **Reserve the result's shape.** Give `Loading` the expected `rows`, text `lines`, `lead`, and the same `action`, `end`, `time` and `marks` slots as the result. Reserve its group heads too. A `Table` takes `loading` and `empty` itself and keeps its head.
- **A way forward.** Let people act in the sentence. Keep the action clear when read by itself.
- **The right sentence.** "Nothing has arrived today." is not "No delivery at gate 2.": say whether nothing exists or the filter found nothing.

## Nothing selected, nothing to do

Two placeholders look the same in every app, so a person knows them at once. Both stand in the middle of the whole free place, without a button.

- **Nothing selected.** Use the preview illustration in an empty detail pane. Invite the person to open an entry.
- **Nothing to do.** A cleared work queue uses `Done`. The check has a closed circular outline and a label for assistive technology. For a cleared message queue, use `Empty` with `<Illustration name="inbox" />` and an appropriate sentence.
- **No screen between.** After an action, the view goes straight to the next entry. When the last one is done, `Done` stands there at once. There is no screen such as "Done, next case".
- **Not for other empty lists.** A list that is empty because nothing came yet, or because of a filter, is `Empty` with its sentence and its way out.

## Fill the available space

Use the same open layout on a page, in a pane and in a section. Keep
one sentence and its action together below the drawing. The parent
sets the available space. Use `fill` when this is the only content. A
section needs no separate frame, divider or smaller design.

On a phone, `<Empty fill>` in a pane also fills the available height when
`Pane.Split` stacks its panes. The picture and text sit in the middle of
the space above the floating action. The workspace reserves that space.

<Example recipe="illustrated-states" height="560" default="Empty" />

| Situation | Illustration name |
| --- | --- |
| First visit or empty folder | `welcome`, `folder` |
| Finished work or a cleared message queue | `done`, `inbox` |
| Blank schedule or empty preview | `calendar`, `preview` |
| Search or filters returned no matches | `search`, `filter` |
| Drop area for an upload | `upload` |
| Missing item or access denied | `missing`, `lock` |
| Load failed or the device is offline | `error`, `offline` |

Reserve the inbox for messages. Use one of the shared drawings at its
intrinsic size. A menu, a table row or a suggestion list has room for a
short status line. Leave those states to the control.

## Empty, failed or notice?

### Empty

- The data loaded, and there is nothing (yet), or nothing that matches the filter.
- Write one sentence with at most one underlined action, and no title. The sentence says alone what is the matter or what a person can do here. Use a second action only when people regularly need it.
- It always shows a motif, in the middle of its place. There is no icon and no coloured circle. `illustration` names the situation; without it the motif is `welcome`, the first entry of a place.
- In a menu, a list of suggestions, a lookup and the sidebar it is one quiet line in the middle, without a motif. The library does this by itself. Set `quiet` for that line only where content stays in sight, such as a calendar that keeps its empty days.
- A place that is empty because something went wrong and that cannot be loaded again from there, such as an error page, takes `<Illustration name="error" />` and no retry; data to load again is `Failed`.

### Failed

- Data that never loaded, in the place of that data.
- Its sentence says what stays as it is; the underlined words in it load again. Its motif is `error`; pass `<Illustration name="offline" />` without a connection.

### Notice

- Something a person must know or do while the page works on: a device that does not answer, a conflict, a waiting approval.
- A failed refresh or "load more" beside content that stays: a band with "Try again" in `actions`, above the content or after the last row. It stays, also while its retry runs, until a read works, so nothing moves.
- Set that action's `busy` while retrying. Keep its label and icon unchanged: the shared Button shows progress, keeps its dimensions and keyboard focus, and ignores another press. It sends `aria-busy="true"` without a native `disabled` attribute, including in the server HTML. Report the result in the notice or refreshed content.
- It names the action ("Check key"); `tone` says what it is: `bad`, `warn`, `note`, `neutral` or `ai`. `note`, a calm hint or a note of a person, and `neutral`, words to read that are no warning such as an internal note or a fact about the place, both stand on the quiet grey ground with a sign in the ink of the words. `warn` is the one warm tone; use it for what asks for attention. The words are one size in every tone: a warning or an error reads as large as a note.
- A `bad` notice is an alert: assistive technology reads it out at once, for a problem that arrives while a person works. A problem that already stands when the page loads, such as a record in error, takes `announce={false}`: it then reads as a note and is not announced on every visit. "Problem" above is such a notice.
- With a title, adjacent actions align with its first line, even when the title or message wraps. Phone actions below the text keep their place.
- Without a title, the sign and any action beside the text align with its first line, including when the message wraps. On the phone, an action below the text leaves the sign beside the first line. A short band keeps its words vertically centred.
- A notice is a band from line to line, also in a `Section` and in a `Dialog`: its tint reaches from edge to edge of what holds it, its words stand on the text edge, and it draws no frame and no line of its own. Notices one under the other touch. A notice whose title says what it is, such as an internal note, may take `icon={false}`: its words start at its inner edge. `inset` is deprecated and changes nothing.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Empty

Use `Empty` when the data has loaded and there is nothing to show. If loading failed, use [`Failed`](/en/ui/v2/states-and-notices/failed). If a list of work is finished, use [`Done`](/en/ui/v2/states-and-notices/done).

- Say everything in one sentence and leave `title` out. “Write the first note here.” already tells that there is none.
- “Nothing has arrived yet.” and “No orders match these filters.” need different sentences and different ways out.
- Put the next step into the sentence: write `{action}` where the link belongs and pass it as `inlineAction`.
- Choose the `illustration` by the situation, not by the thing: a list of calendars without a match is `search`. Leave it out for the first entry of a place.
- Do not draw an empty line or an icon in a circle of your own. In Cloud, the repository check `state-motifs` reports both, and `quiet-states` reports a `title` in an app.

```tsx
<Empty
  illustration={<Illustration name="filter" />}
  text="No orders match these filters. You can {action}."
  inlineAction={{ label: "clear the filters", onClick: clearFilters }}
/>
```

#### Details

- **Translations.** Keep the whole sentence with its `{action}` in the message catalogue, so each language can place it. Without `{action}` the link follows the sentence.
- **Names in the sentence.** If the sentence quotes something a person typed, put it before `{action}`. Only the last `{action}` becomes the link.
- **Link or button.** Pass `href` when the action leads to another page and `onClick` when it changes this one. Set `busy` on it while it runs.
- **Place.** The state stands in the middle of the free space of its page, pane or section. `fill` lets it take all of that space where nothing else stands.
- **Old calls.** `tone="bad"` still chooses the motif `error`. Do not use `tone` in new code.
- **Heading.** Use `title` only when the state is a whole page without a heading of its own. It is a level 2 heading; `titleLevel` changes the level.

<Props of="Empty" />

### Done

Use `Done` where a list of work stood once the last item is finished, such as cleared approvals. It shows a check and no words.

Always pass a `label` that says what is finished. Only screen readers hear it. If people should see words too, use [`Empty`](/en/ui/v2/states-and-notices/empty) with `<Illustration name="done" />`.

Do not use it for a list that is empty for another reason, such as a filter or a first visit. That is `Empty`.

#### Details

Show it right after the last item is done, without a screen in between. It announces its label to screen readers when it appears.

<Props of="Done" />

### Loading

Use `Loading` in the place of a list until its rows arrive. Give it the shape of the rows to come, so nothing moves when they do: the usual number of `rows`, the text `lines` and what stands at the start and the end.

- A `Table` has its own `loading` prop. Do not replace it with `Loading`.
- For a layout of your own use [`Loading.Text` and `Loading.Lead`](/en/ui/v2/states-and-notices/loading-parts-in-your-own-markup).
- Data that is there when the server renders the page needs no loading state.

This holds the place of rows with an icon, three lines of text, a button and a menu:

```tsx
<Loading rows={3} lines={3} lead="icon" action="icon" end="button" marks />
```

#### Details

- **Same names as `Row`.** `lines`, `action`, `end`, `time` and `marks` match the props of `Row`. Set the ones your rows use. Take `action="icon"` when the button has an icon, and `marks="chip"` when the marks are a status chip.
- **Text that wraps.** Give the number of lines for wide and narrow windows; narrow is below 1024 px. Both lists have one number for each text line of the row:

```tsx
<Loading
  rows={4}
  lines={{ wide: [1, 1], narrow: [1, 2] }}
  lead="mark"
  action="icon"
/>
```

- **Groups.** `groups` replaces `rows` and keeps room for the group heads. Use `head: "section"` when each group is a `Section`:

```tsx
<Loading groups={[2, 3]} lines={2} />
<Loading
  groups={[{ rows: 2, head: "section" }, { rows: 3, head: "section" }]}
  lines={2}
/>
```

- **Timelines.** For a [timeline](/en/ui/v2/identity#digest-activity) in a `VirtualList`, use `<Loading lines={2} lead="timeline" />` for the first page and `loadingShape={{ lead: "timeline" }}` on the list for the next ones.
- **Tables.** Keep the current rows in a table while it refreshes. It then draws placeholders in their shape and keeps its group heads. In a flat virtual table, pass the current number of rows as `loading`.
- **Screen readers.** They hear “loading” once. The placeholders are hidden from them and take no focus.

<Props of="Loading" />

### Loading parts in your own markup

Use these two when you draw the rows or cards yourself, for example in a `Canvas` or as the placeholder of a `VirtualList`. A list of `Row`s loads with [`Loading`](/en/ui/v2/states-and-notices/loading), a `Table` with its `loading` prop.

Keep your own markup while it loads, and put a placeholder where each piece will stand: `Loading.Text` for words, `Loading.Lead` for an icon, a picture or an avatar.

<Example recipe="loading-parts" height="360" default="Loaded" />

#### Details

- **`Loading.Text`** is as high as one line of the text around it. Put it inside the `Text` that will hold the words. `lines` keeps room for text that wraps. `width` takes pixels (`40`) or a share (`"45%"`).
- **`Loading.Lead`** fills the box it stands in and takes its corners. Give that box a size. Set `shape="round"` for an avatar.
- **Screen readers.** Both are hidden from them. Set `said` on the first `Loading.Text`, and “loading” is read once.

<Props of="Loading.Text" />

<Props of="Loading.Lead" />

### Failed

Use `Failed` in the place of content that never loaded. Say what is missing and what is still safe, such as a filter or a draft. The button that loads again is part of it.

If older content is still on screen, keep it and put a [`Notice`](/en/ui/v2/states-and-notices/notice) with a retry above it instead.

#### Details

- **Beside content.** `quiet` leaves out the drawing: one line in the middle, for a deed that failed or a next page that did not load while the content stays in sight.
- **While it retries.** `Failed` has no busy state. Show [`Loading`](/en/ui/v2/states-and-notices/loading) in its place until the answer arrives:

```tsx
<Show when={!orders.loading} fallback={<Loading rows={5} lines={2} />}>
  <Failed text="The orders could not be loaded." onRetry={reload} />
</Show>
```

- **Focus.** After a retry with the keyboard, the focus moves to the first control of the content that arrives.
- **The words of the button.** By default they stand after the sentence, in the language of the page. To place them inside, write `{action}` in `text` and pass matching words as `retryLabel`.
- **Whole page.** Add `<Illustration name="error" />` when the failed content fills the page. Leave it out in a list.
- **Heading.** Leave `title` out: the sentence names what is missing. Set it only when the failure is a whole page without a heading of its own.
- **Screen readers.** The text is read at once when the state appears.

<Props of="Failed" />

### Illustration

Pass an illustration to `Empty` or `Failed` when the state fills a page, a pane or a section. Choose the name by the situation; the [table above](/en/ui/v2/states-and-notices#fill-the-available-space) lists them.

Do not use one in a dense list, a menu or a dialog. An icon and a short sentence are enough there.

#### Details

The drawing takes the colour of the app and follows light and dark. It has one fixed size. Screen readers skip it, so the sentence below it must say everything.

<Props of="Illustration" />

### Notice

Use a notice for something people must know or act on while the page keeps working: a conflict, a device that does not answer, a waiting approval. Put it above the content it is about.

- Choose `tone` by meaning: `bad` for a problem, `warn` for something that needs attention, `note` and `neutral` for plain information, `ai` for words written by the assistant.
- Say what is wrong and what follows from it, then name the action: “Check key”, not “Learn more”.
- To confirm something that just happened, use a [toast](/en/ui/v2/dialogs-and-overlays/toast). For content that never loaded, use [`Failed`](/en/ui/v2/states-and-notices/failed).

#### Details

- **Actions.** `actions` takes up to two quiet buttons. Use `primary` for the one thing to do, with at most one quiet action beside it. If there are several ways out, pass up to four `deeds`; they stand below the text, and `actions` and `primary` are then not shown.
- **Retry.** Keep the notice mounted while the retry runs, and set `busy` on its action. The button keeps its size and the focus. Remove the notice when the data has arrived.
- **Disabled actions.** Set `disabled` on the action and say why in the text.
- **Screen readers.** A `bad` notice is read at once when it appears. Set `announce={false}` for a problem that was already there when the page loaded, or it is read on every visit.
- **Width.** A notice reaches from edge to edge of its pane, section or dialog. Do not wrap it in a box.
- **Icon.** `icon={false}` removes it, for example when the title already says “Internal note”. An action with the same icon as the notice shows only its words.

<Props of="Notice" />

### Progress

Use `Progress` when you know the total, such as uploaded files or used storage. Pass `value` and `of` in the same unit.

Give it a `label` that says the numbers in words, as in `<Progress value={3} of={8} label="3 of 8 files uploaded" />`. It stands beside the bar and names it for screen readers.

#### Details

- Set `status` to `warn` when a limit is close and to `bad` when it is reached. Colour alone is not enough: say it in words beside the bar too.
- For content that is still loading use [`Loading`](/en/ui/v2/states-and-notices/loading). For work that runs on while people do something else use [`ProgressTray`](/en/ui/v2/states-and-notices/progress-tray).

<Props of="Progress" />

### ProgressTray

Use a tray for work that runs on while people keep working, such as an upload of many files. Render it as the last child of the `Pane`; it floats above the content.

Pass only the rows worth a look: what runs now, what failed and what comes next. Count the rest in `foot`.

#### Details

- **Progress.** `progress` is a fraction from 0 to 1. `summary` says the same in words below the title.
- **Open or folded.** Keep `open` in your component. A tray that is updated then stays the way the person left it. Escape inside the tray folds it and does not stop the work.
- **Retry.** Give a failed row `error` with the reason, and `onRetry` if repeating it is safe.
- **Screen readers.** They hear only `announce`, each time it changes. Keep it to one short sentence.
- **When it ends.** Remove the tray once everything has succeeded, or pass `onClose` so people can close the summary.

```tsx
import { ProgressTray, type ProgressTrayRow } from "@k2b/ui/v2";
import { createSignal } from "solid-js";

export function Uploads(props: { rows: ProgressTrayRow[]; done: number; total: number }) {
  const [open, setOpen] = createSignal(true);
  const summary = () => `${props.done} of ${props.total} files uploaded`;
  return (
    <ProgressTray
      title="Uploading files"
      icon="upload"
      summary={summary()}
      announce={summary()}
      progress={props.total > 0 ? props.done / props.total : 0}
      rows={props.rows}
      open={open()}
      onOpenChange={setOpen}
    />
  );
}
```

<Props of="ProgressTray ProgressTrayRow" />

### ErrorScreen

Use it when a whole page could not open: not found, no access or a server error. Render it alone in a `Pane`. If only a part of the page failed, use [`Failed`](/en/ui/v2/states-and-notices/failed) there.

Say in one sentence what happened or what to do now, and offer one or two ways out. The first is a `primary` button. After a server error that is “Try again”, otherwise a page that surely works.

#### Details

- **Cloud apps.** Cloud already draws its own error pages with this screen. Use it yourself only for a page your app decides not to open.
- **Heading.** `title` is the level 1 heading, so the page needs no head of its own. Screen readers skip `code`, so the title must say what happened.
- **Narrow column.** `compact` fits the screen into a column of text on a page without the app’s navigation.
- **Foot.** `foot` takes one quiet line, such as an error number. `ErrorScreen.Invite` is a quiet button for it: it shows `keys` on a device with a keyboard and `touch` on a touch screen. It draws the key named in `keyCap`, but you handle the key press yourself.

<Props of="ErrorScreen ErrorScreen.Invite" />

## Not in v2 yet

A whole data area whose headings and labels are placeholders too: `Table loading` keeps its column head, and `Facts loading` and `Cells.Cell loading` keep their labels, as the result will have the same ones. Where a whole area must be blank, write `// k2b-ui gap: loading labels` at that place.

## Do and don't

### Do

- Put the state where the data will stand, inside the same `Pane`.
- Give `Loading` the number of rows that usually come.
- Say in the status row that a connection retries on its own.
- Name the action in a `Notice`: "Check key", not "Learn more".

### Don't

- Put a box, a frame or a big picture around a state.
- Put `Failed` beside rows or fields that stay on screen; a `Notice` with a retry says it there.
- Show a toast for a problem that stays at a place.
- Use one sentence for "nothing yet" and "nothing behind this filter".

## Next

[Frame](/en/ui/v2/frame)
