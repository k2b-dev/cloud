---
thumbnail: states
---

# States and notices

A useful empty state tells people whether to start, broaden a search, wait or try again. Put it where the content will appear.

## The states of a list

The incoming goods list distinguishes a first delivery from an empty search. Switch the example between empty, filtered, failed and done.

<Example recipe="states" height="440" default="Rows" />

Every state keeps these rules:

- **In place.** The state stands where the rows will stand. The head and the status row stay; only the place of the data changes.
- **Reserve the result's shape.** Give `Loading` the expected `rows`, text `lines`, `lead`, and the same `action`, `end`, `time` and `marks` slots as the result. Reserve its group heads too. A `Table` takes `loading` and `empty` itself and keeps its head.
- **A way forward.** Let people act in the sentence. Keep the action clear when read by itself.
- **The right sentence.** "Heute ist noch nichts angekommen." is not "Keine Lieferung an Tor 2.": say whether nothing exists or the filter found nothing.

## Nothing selected, nothing to do

Two placeholders look the same in every app, so a person knows them at once. Both stand in the middle of the whole free place, without a button.

- **Nothing selected.** Use the preview illustration in an empty detail pane. Invite the person to open an entry.
- **Nothing to do.** A cleared work queue uses `Done`. The check has a closed circular outline and a label for assistive technology. For a cleared message queue, use `Empty` with `<Illustration name="inbox" />` and an appropriate sentence.
- **No screen between.** After a deed, the view goes straight to the next entry. When the last one is done, `Done` stands there at once. There is no screen such as "Erledigt – Nächster Fall".
- **Not for other empty lists.** A list that is empty because nothing came yet, or because of a filter, is `Empty` with its sentence and its way out.

## Fill the available space

Use the same open layout on a page, in a pane and in a section. Keep the
title, one sentence and its action together below the drawing. The parent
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
- Write a short title and one sentence with an underlined action. Use a second action only when people regularly need it.
- A place that holds nothing because something went wrong or waits, and that cannot be loaded again from there, such as an error page: `tone="bad"` or `tone="warn"` colours its sign. It shows no retry; that is `Failed`.
- A place that holds the app's own word on what to do instead, such as a task the phone leaves to a computer: `tone="app"` draws the sign as the app's mark, a tinted square in the app's colour. `Pane wideOnly` uses it.

### Failed

- Data that never loaded, in the place of that data.
- Its sentence says what stays as it is; its button loads again.

### Notice

- Something a person must know or do while the page works on: a device that does not answer, a conflict, a waiting approval.
- A failed refresh or "load more" beside content that stays: a band with "Erneut versuchen" in `actions`, above the content or after the last row. It stays, also while its retry runs, until a read works, so nothing moves.
- Set that action's `busy` while retrying. Keep its label and icon unchanged: the shared Button shows progress, keeps its dimensions and keyboard focus, and ignores another press. It sends `aria-busy="true"` without a native `disabled` attribute, including in the server HTML. Report the result in the notice or refreshed content.
- It names the deed ("Schlüssel prüfen"); `tone` says what it is: `bad`, `warn`, `note`, `neutral` or `ai`. `note`, a calm hint or a note of a person, and `neutral`, words to read that are no warning such as an internal note or a fact about the place, both stand on the quiet grey ground with a sign in the ink of the words. `warn` is the one warm tone; use it for what asks for attention. The words are one size in every tone: a warning or an error reads as large as a note.
- A `bad` notice is an alert: assistive technology reads it out at once, for a problem that arrives while a person works. A problem that already stands when the page loads, such as a record in error, takes `announce={false}`: it then reads as a note and is not announced on every visit. "Problem" above is such a notice.
- With a title, adjacent deeds align with its first line, even when the title or message wraps. Phone deeds below the text keep their place.
- Without a title, the sign and any deed beside the text align with its first line, including when the message wraps. On the phone, a deed below the text leaves the sign beside the first line. A short band keeps its words vertically centred.
- A notice is a band from line to line, also in a `Section` and in a `Dialog`: its tint reaches from edge to edge of what holds it, its words stand on the text edge, and it draws no frame and no line of its own. Notices one under the other touch. A notice whose title says what it is, such as an internal note, may take `icon={false}`: its words start at its inner edge. `inset` is deprecated and changes nothing.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Empty

Keep the complete sentence in the message catalogue, including punctuation.
`{action}` places a single underlined link or button in it. Place a quoted
user title before the action. The last marker supplies the action so a
literal `{action}` in the title stays text. A link needs an actual `href`.
Use `onClick` to change the current state in place.
While an inline button is working, set `busy` on its action to keep focus,
announce its state and ignore another press. When the marker is absent,
the action follows the sentence with a space.

```tsx
<Empty
  illustration={<Illustration name="filter" />}
  title="No orders match"
  text="Try another date or {action}."
  inlineAction={{ label: "clear the filters", onClick: clearFilters }}
/>
```

<Props of="Empty" />

### Done

`Done` centres a check with a closed ring in the free space. Provide a localized `label` to describe what is complete. For visible words, pair `Empty` with `<Illustration name="done" />`.

<Props of="Done" />

### Loading

Skeleton rows where the list will stand. Set `lines={1}`, `2` or `3` for the same text slots as `Row.lines`. Set `lead="icon"`, `"mark"` or `"avatar"` to reserve the lead's size and text edge. Add `action="icon"` for a row with an action button that has a symbol, `action` for one with words alone: it reserves the button beside the title on wide screens and below the text on phones. Add `end="text"` or `end="button"` for what `Row.end` holds after the action: words such as "Joined", or one icon button such as a "…" menu. Add `time` and `marks` when those slots are present.
Use `marks="chip"` for a status chip, so the skeleton shares its baseline as well as its height. Boolean `marks` reserves text marks.

For a [timeline](/en/ui/v2/identity#digest-activity) in a two-line `VirtualList`, use `<Loading lines={2} lead="timeline" />` for the first page. Set `loadingShape={{ lead: "timeline" }}` on the list for later pages. The placeholders keep the 17 px markers, connecting line, and both text lines in place.

The skeleton leaves out what it cannot know: more than one icon button at the end, the words of buttons and the wording of text. Its bars have a fixed width, so a longer text or button can reach further left; no line moves up or down for it.

A three-line list with an icon, an action and marks uses:

```tsx
<Loading rows={3} lines={3} lead="icon" action="icon" end="button" marks />
```

For text that wraps, give the visual line count of each text slot at wide and narrow widths. Both tuples have the same length as `Row.lines`; narrow means below 1024 px, matching the row's phone layout. For a two-slot shift row whose second slot wraps to two lines on the phone:

```tsx
<Loading rows={4} lines={{ wide: [1, 1], narrow: [1, 2] }} lead="mark" action="icon" end="text" />
```

Measure these counts with representative result text at the same available width. They describe the expected shape; a loading state cannot predict unknown text, translations or arbitrary wrapping. A three-slot `Row` truncates its text, so each slot normally reserves one visual line.

For grouped lists, `groups` gives each group's row count and replaces `rows`. Numbers reserve `ListGroup` heads; `{ rows, head: "section" }` reserves a `Section` head and that section's bottom spacing and line:

```tsx
<Loading groups={[2, 3]} lines={2} />
<Loading groups={[{ rows: 2, head: "section" }, { rows: 3, head: "section" }]} lines={2} lead="mark" action />
```

When refreshing a flat virtual table, pass the current row count in `loading` and keep the rows in place. The table draws placeholders in the same window and preserves the space above and below it. An explicit placeholder count that differs from the current count still reserves the requested number of rows.

A `Table` with existing grouped rows keeps the place of its group heads and each group’s row count during later loads. Set `loading` on the table: its data rows become skeletons, and each group head becomes one bar over its words, count and action, which nobody sees or reaches until the new rows arrive. The column head stays, as the columns do not change.
On the phone, existing rows supply their avatar or picture, time, and marks to the loading shape, with or without groups. The selection box takes the place of an avatar and stays beside a product picture. Extra loading rows repeat the last row's shape. Without data, the table reserves two text lines and space for the selection box if present.

The skeleton uses the result row's text roles, padding, minimum heights and control layout. It announces loading once; its bars and reserved controls are hidden from assistive technology and take no focus.

<Props of="Loading" />

### Loading parts in your own markup

An own drawing, such as a port's rows in a `Canvas` or a virtual list's placeholder row, keeps its own markup while it loads. Put a placeholder in each place that will hold something: `Loading.Text` where words will stand and `Loading.Lead` where a sign, picture or avatar will stand. The rows keep their height, because each placeholder takes the size of what replaces it.

- `Loading.Text` is one bar as high as a line of the text where it stands; the font and line height of that place decide. `lines` reserves wrapped lines. The bar fills 60 % of its box; `width` sets pixels (`40`) or a share (`"45%"`).
- `Loading.Lead` stands in the box that will hold the sign, picture or avatar and fills it: it takes that place's size and corners. With `shape="round"` it is a circle.
- Both are hidden from assistive technology and take no focus. Set `said` on the first bar of one load, and it says "loading" once.

<Example recipe="loading-parts" height="360" default="Loaded" />

A list of `Row`s loads with `Loading`, and a `Table` with its own `loading`: use the parts only where the markup is your own.

<Props of="Loading.Text" />

<Props of="Loading.Lead" />

### Failed

Use `Failed` when the initial content could not load. The retry label defaults to the language of the page. Put `{action}` in the sentence and use `retryLabel` to match its grammar. A retry preserves the focus target while the user waits.

`Failed.onRetry` does not take an `Action` or a busy state. Replace that initial failure with `Loading` while retrying. For a retry beside content that stays, keep a `Notice` mounted and set its action's `busy` instead.

<Props of="Failed" />

### Illustration

`Illustration` uses the inherited app colour and theme. It has a fixed 160 × 120 px frame with a centred drawing. The surrounding text carries the meaning for assistive technology.

<Props of="Illustration" />

### Notice

A band with a sign, a sentence and its consequence, and at most two deeds at its end; a deed that cannot be taken now is `disabled`, and the sentence says why. A state with several ways out, such as a copy a device could not save, takes up to four `deeds` instead: on a line of their own under the words, the first framed and the others quiet, two to a line on a phone. A name too long for its place ends in "…" and keeps its whole name as its title. With `deeds`, `actions` and `primary` do not show.

<Props of="Notice" />

### Progress

Show a known total in the same units as the current value. Give the bar a readable label, as in `<Progress value={3} of={8} label="3 of 8 files uploaded" />`.

<Props of="Progress" />

### ProgressTray

Track a batch while people keep working. Pass a fraction from 0 to 1 as `progress`, a visible `summary` and one short `announce` message for screen readers.

<Props of="ProgressTray ProgressTrayRow" />

Keep `open` in the parent so progress updates respect the user’s choice to collapse the list. Escape inside the tray collapses it without stopping the work. Show active and failed items, summarize the remaining queue in `foot`, and offer `onRetry` only for items that are safe to repeat.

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

Mount the tray when the first batch has a positive total. Remove it when all files succeed, or supply `onClose` so people can dismiss the final summary.

### ErrorScreen

A whole page that could not open (403, 404, 5xx), alone in its pane and without a head: the code large as an outline, alone, then the title, one sentence and two ways out in the middle of the page, and a quiet foot such as the waiting game. With `compact` it stands in a narrow column of words, such as the Empfang frame of a page outside the shell: at the column's start, the code smaller, the title in the lead size and the ways out over the column's whole width. `ErrorScreen.Invite` draws the key its words name as a key cap when given `keyCap`, such as "Leertaste".

<Props of="ErrorScreen ErrorScreen.Invite" />

## Not in v2 yet

A whole data area whose headings and labels are placeholders too: `Table loading` keeps its column head, and `Facts loading` and `Cells.Cell loading` keep their labels, as the result will have the same ones. Where a whole area must be blank, write `// k2b-ui gap: loading labels` at that place.

## Do and don't

### Do

- Put the state where the data will stand, inside the same `Pane`.
- Give `Loading` the number of rows that usually come.
- Say in the status row that a connection retries on its own.
- Name the deed in a `Notice`: "Schlüssel prüfen", not "Mehr erfahren".

### Don't

- Put a box, a frame or a big picture around a state.
- Put `Failed` beside rows or fields that stay on screen; a `Notice` with a retry says it there.
- Show a toast for a problem that stays at a place.
- Use one sentence for "nothing yet" and "nothing behind this filter".

## Next

[Frame](/en/ui/v2/frame)
