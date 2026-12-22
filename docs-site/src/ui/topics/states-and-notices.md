---
thumbnail: states
---

# States and notices

What a place shows when its data is not simply there: nothing yet, nothing behind a filter, still loading, failed to load. Each state stands where the data will stand, with one way out, and nothing above it moves. A `Notice` says what a person must know or do.

## The states of a list

Incoming goods of a workshop. Switch the state: "Empty" and "Filtered" are two different sentences with their own way out, "Loading" holds the place of the four rows that usually come, and "Failed" offers "Erneut versuchen" in the place of the rows. "Problem" is a scale that does not answer, something a person must fix, while the list stays. "Reconnecting" is a live connection that retries on its own: it says so in the status row, without a button. "Notice" is a fact about the place that is no warning, in a neutral notice. "Done" is the view of what is left to check when everything is checked: a check and nothing else.

<Example recipe="states" height="440" default="Rows" />

Every state keeps these rules:

- **In place.** The state stands where the rows will stand. The head and the status row stay; only the place of the data changes.
- **Reserve the result's shape.** Give `Loading` the expected `rows`, text `lines`, `lead`, and the same `action`, `end`, `time` and `marks` slots as the result. Reserve its group heads too. A `Table` takes `loading` and `empty` itself and keeps its head.
- **A way out.** `Empty` names the one next deed ("Lieferung erfassen", "Filter zurücksetzen"); `Failed` loads again. A failed load has "Erneut versuchen" in two places: `Failed` where data never loaded, and a `Notice` beside content that stays.
- **The right sentence.** "Heute ist noch nichts angekommen." is not "Keine Lieferung an Tor 2.": say whether nothing exists or the filter found nothing.

## Nothing selected, nothing to do

Two placeholders look the same in every app, so a person knows them at once. Both stand in the middle of the whole free place, without a button.

- **Nothing selected.** A detail column with nothing open shows the `click` sign in a grey circle and "Nichts ausgewählt" under it. `Workspace detail` draws it by itself: an app passes no `detailEmpty` text or icon. It passes them only where the column holds no choice of an entry, and says why at that place. `detailEmpty.hero` may still stand above it. With `detailEmpty.widen` the list takes the place instead, and no placeholder stands.
- **Nothing to do.** A list of open work that is cleared, such as open cases or deliveries to check, shows `Done`: a check in a green circle and no words. Assistive technology hears "Nichts zu tun", or the sentence in `label`, such as "Alle Lieferungen sind geprüft."
- **No screen between.** After a deed, the view goes straight to the next entry. When the last one is done, `Done` stands there at once. There is no screen such as "Erledigt – Nächster Fall".
- **Not for other empty lists.** A list that is empty because nothing came yet, or because of a filter, is `Empty` with its sentence and its way out.

## A main page that is empty

When the whole place of a main page is empty, failed or opened for the first time, `Empty` and `Failed` take an `Illustration` above a short title, the sentence and the way out, in the middle of the place. Switch the state: an empty folder, a failed load, nothing found, no access and a first start.

<Example recipe="illustrated-states" height="560" default="Empty" />

- **One motif of the set.** `folder`, `inbox`, `search`, `error`, `upload`, `calendar`, `lock` or `welcome`: pick the one that says what the place is. The picture takes the app's colour and the theme by itself; an app never draws, colours or scales one. A new motif is drawn in `@k2b/ui` and joins the set.
- **Only the whole place.** A dense list, a section inside a page, a table, a toolbar, a menu and a dialog keep the round sign of `Empty` and `Failed`.
- **Fixed size.** Every motif is 160 × 120 px, drawn at 1:1 and never stretched, also in a narrow column and on the phone.

## Empty, failed or notice?

### Empty

- The data loaded, and there is nothing (yet), or nothing that matches the filter.
- One sentence and one way out; a second, quieter one only when a person often needs it, such as "Ganzes Notizbuch zeigen" after "Filter zurücksetzen".
- A place that holds nothing because something went wrong or waits, and that cannot be loaded again from there, such as an error page: `tone="bad"` or `tone="warn"` colours its sign. It shows no retry; that is `Failed`.
- A place that holds the app's own word on what to do instead, such as a task the phone leaves to a computer: `tone="app"` draws the sign as the app's mark, a tinted square in the app's colour. `Pane wideOnly` uses it.

### Failed

- Data that never loaded, in the place of that data.
- The sentence says what stays in place. The underlined retry button follows
  the text. To place it within a translation, use `{action}` in `text` and
  set `retryLabel` to words that fit the sentence.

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

An `Empty` on its own in a pane centres the sign and message in the available
space. Set `fill` when the state shares that space with other content. For a
simple action such as clearing a search, put the action directly in the text.

```tsx
<Empty icon="filter-off" text="No matches." inlineAction={{ label: "Reset the active filters.", onClick: reset }} />
```

Keep a separate button for a primary action such as creating the first item.

<Props of="Empty" />

### Done

Nothing to do: a check in a green circle in the middle of the free place, with its words for assistive technology only.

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

Data that never loaded, with "Erneut versuchen" in the language of the page.

`Failed.onRetry` does not take an `Action` or a busy state. Replace that initial failure with `Loading` while retrying. For a retry beside content that stays, keep a `Notice` mounted and set its action's `busy` instead.

<Props of="Failed" />

### Illustration

A spot illustration for `Empty` or `Failed` on a main page: one motif of a fixed set, 160 × 120 px, in the app's colour and the theme, hidden from assistive technology.

<Props of="Illustration" />

### Notice

A band with a sign, a sentence and its consequence, and at most two deeds at its end; a deed that cannot be taken now is `disabled`, and the sentence says why. A state with several ways out, such as a copy a device could not save, takes up to four `deeds` instead: on a line of their own under the words, the first framed and the others quiet, two to a line on a phone. A name too long for its place ends in "…" and keeps its whole name as its title. With `deeds`, `actions` and `primary` do not show.

<Props of="Notice" />

### ErrorScreen

A whole page that could not open (403, 404, 5xx), alone in its pane and without a head: the code large as an outline, alone, then the title, one sentence and two ways out in the middle of the page, and a quiet foot such as the waiting game. With `compact` it stands in a narrow column of words, such as the Empfang frame of a page outside the shell: at the column's start, the code smaller, the title in the lead size and the ways out over the column's whole width. `ErrorScreen.Invite` draws the key its words name as a key cap when given `keyCap`, such as "Leertaste".

<Props of="ErrorScreen" />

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

[Content](/en/ui/v2/content)
