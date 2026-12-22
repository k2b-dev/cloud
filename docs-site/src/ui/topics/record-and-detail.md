---
thumbnail: record
---

# Record and detail

One thing with everything about it: a customer, a contract, a delivery. The record's name stands in the head, its areas are tabs, and what needs a person comes before its history.

## A record, first tab

A customer file: `RecordHead` in the head, the areas as `Tabs` over the pane, a pinned note and the key statements in `Cells` across both columns, then the main column beside an info column. "Anstehend" comes first, the history after. Switch the state: the history loads on its own, so its state stands in its section and the rest of the record stays.

<Example recipe="record" height="640" default="Customer" />

## A tab with groups

The deliveries of the same customer. A `Band` in a tone carries the one statement of the tab; each delivery is a `Group` with its way as `Steps`, a small table and its facts. A finished delivery is folded to its head.

<Example recipe="record-groups" height="640" default="Deliveries" />

## A head that scrolls away

A record with a tall head, its facts and its problem: with `Pane headScrolls` the head stands first in the column and scrolls with it. Once it has gone, its line stays over the pane's top: the sign, the name, the facts that fit and the same deeds, with no sign of a problem or a note beside the name, and the tabs stick under it. Nothing jumps, because the head never changes its height. On the phone the head scrolls away whole and no line comes: the way back stays and carries the head's deeds at its end as square symbols, room for two and "…". A deed or a fact the phone does without is marked `wideOnly` (`Button wideOnly`, `Menu wideOnly`, `RecordFact.wideOnly`), and the app keeps it in its "…" or its foot; nothing gives way on its own, and while developing the pane warns of more deeds than fit. Scroll the example.

<Example recipe="record-scroll" height="640" default="Delivery" />

### A head over a large table

A record whose column is a table that scrolls itself (a windowed `Table virtual`, or a large `Table sticky`) needs no prop: on a wide screen its `RecordHead` gives way to the rows as they scroll, pixel for pixel, down to its line of 60 px with the sign, the name and the deeds. The quiet line, the facts, the way (`steps`), the problem and the note fade out by half the way, the sign goes from 40 to 32 px and the name from 18 to 16 px. The head's `tabs`, the pane's `status` (such as a `FilterBar`) and the table's column head stand under it; scrolled back to the top, the head stands whole again. The rows move with the finger and nothing jumps. The server draws the whole head, so the first frame is the same with and without script. With less motion, the head on a wide screen stays as it is. On the phone the head, its tabs, the `status` and the way back scroll away with the rows, pixel for pixel, and come back with them, so the rows get the whole screen; this follows the finger and does not animate, so it holds with less motion too. A drag on the head moves the rows, its deeds, links and tabs stay pressable, and the focus that comes to a part that went up brings it back into sight. A phone's sheet (`phone="sheet"`) keeps its head with its grip. Use `Pane headScrolls` instead for a column that scrolls as a whole.

### Page through a list

A record opened from a list can page through it with `RecordHead pager`: "‹ 3 von 17 ›" stands before the deeds, "3 von 17" leads back to the list, and the two steps open the record before and after. The app gives the place (`index`, counted from 1), the `total` and the addresses (`list`, `prev`, `next`), each with an `onNavigate` where it opens records in place. On the first and the last record the missing step stays, disabled, and the place of "3" is as wide as the largest place, so nothing in the head moves from record to record. ← and → page as well: never in a field, a dialog, a menu, a listbox, on a tab or a `SegmentedControl`, or in another part that moves with arrows itself (a choice, a slider, a grid), never with a modifier, never on a held key and never while an input method composes, one press for one record. They page the nearest paged record around the focus (a record inside another, such as a position in a delivery, pages itself); with the focus on the page itself only a page's one pager takes them, so of two paged records side by side only the one a person works in moves. The line of a head that scrolled away carries the pager too. On the phone only the two symbols stand: in the head, or, where the head scrolls away, at the end of the way back before the deeds, which keeps room for them. Choose the state "Paged".

## Section or group?

### Section

- A titled part of the page: "Anstehend", "Vorgänge", "Kontakt". A long title, such as a question, wraps.
- `meta` adds a quiet note after the count, such as the day of a day list ("Today 5 Mon 30 Nov"). Where the line has no room it is cut with "…" before the deeds, which keep their place.
- Rows, `Facts`, a `Digest` or groups stand directly in it.
- One line at its end, none under its head or between its entries.

### Group

- What belongs together inside a part: one delivery, one thread.
- A frame with a tinted head, no line inside, `folded` when it is done.
- Never in another group and never in a `Band`.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code. The record's areas are [Tabs](/en/ui/v2/frame).

### RecordHead

Set `compact` in a detail pane to bring the actions and second line closer together. The back action stays available on a narrow screen.

Use `RecordHead` as the `head` of a record's pane. The expanded head shows a 40 px sign, the record name (18/600) and its actions on the app's tint. The name and supporting text (`meta`) wrap. On a phone, actions with icons show just the icon. A `Button closes` moves to the way back.

To link a customer under the name, pass `meta={<Text href={customer.url}>{customer.name}</Text>}`. The link appears once, outside the heading. A scrolling head repeats only plain text in its compact summary.

For a long generated title, `<RecordHead name={title} clampName />` shows up to two lines in an expanded pane head or a head bar. The heading and its native tooltip keep the complete text. Without `clampName`, the name wraps between words. A word wider than the line ends in an ellipsis. The full name remains available in the heading and tooltip.

Put the key facts under the name, usually up to four. Each label sits above its value. Text wraps, and a `Chip` amount keeps its arrow, number and currency together. Phones show two facts per row where they fit. A wide amount can use a row of its own.

Follow the facts with `steps` for progress, a problem or a `note` with its action, then tabs along the bottom edge. Keep these details in the head so readers find them together.

A record that goes a way, such as an invoice from draft to paid, gives its head `steps`: the same data as a `Steps` (`items` and `label`), which the head draws under the facts. It starts where the name starts, 16 px under the facts (14 px on the phone), and as far from the name's line where the head has no facts. It runs across where every step's words fit and down where they do not, as any `Steps` does, so on the phone it runs down from the first paint on. Put the way in the head only when it is the record's state at a glance; a way among other content, such as a delivery in a customer's file, stays a `Steps` in the page. Choose the state "Way" of the delivery above.

A deed that must stay in sight with its words, such as "Widerrufen" of a shared link, goes in the head's `deeds`: a row under the facts, after the way, that starts where the name starts. It never folds into "…", beside a long name or on the phone, where the head's `actions` fold or keep only their symbol. A head in its one line (`condense`) leaves the row out and lists these deeds in its "…", after the folded `actions`. The head's usual deeds stay `actions`.

When the record's columns scroll under its head rather than with it, such as a document beside its facts in a `Pane.Split`, `condense` keeps the head in one line while a column is scrolled: past 200 px of scroll it shows its sign at 32 px, the name, its kinds, a `brief` (such as the open amount as `<Chip amount="in">`), the primary deed and "…". Its quiet line, facts, way, problem and note leave, and its other deeds go into the "…". Below 120 px it is full again, so it never flickers, and a column that would not stay past 200 px with the head in one line keeps the full head. The column keeps its scroll: where a person scrolls, the content glides up by what the head gives up, drawn with transforms only; a scroll the page makes, such as a restored position, and less motion change the head at once. The brief stands in a small, regular-weight pill, so a record number such as "RE-2612-00004" stays whole beside it on a phone; only a longer name is cut with "…" before the brief or a deed, down to 6ch. On the phone the line leaves out the sign, the kinds and the primary deed (`Button floats`) where the workspace's floating button stands for it, and the name leads the line in its full size. The server draws the full head. Do not combine it with `Pane headScrolls`.

In the head `Bar start`, such as a record opened beside a list, it is the identity in the bar's line: picture, name, kinds and identifiers that give way when room is short. A person leads with a round `avatar`; a place or thing, such as a venue, with a square `mark`: its symbol on its colour, or its logo. On the phone, picture, name and the head's actions stay in one row and the name is cut with "…". With `wrap`, the name wraps between words on desktop and phone. An overlong word ends in an ellipsis. The head grows with the name, including in the server markup, so mounting does not move the content below. Renaming to a longer name can increase the head height. Kinds sum up; whatever a kind says also stands in the facts, because on the phone kinds give way to the name: a kind that finds no room beside the name leaves the head. In a narrow place such as a side panel, `compact` sets the name in a row's strong words (14/600). `switcher` chooses what the record shows right beside its name, such as a chat's thread: a `Menu variant="text"` whose words may end with a `Dot` for news in another choice. Where the row is short, the name is cut with "…" first, down to 6ch so it stays known; then the switcher cuts its words with "…", while its dot and chevron stay whole and its whole words remain its name and its hint on hover.

In a head bar, pass `ids={[{ label: "Customer", value: "K7R2M", href: customerUrl, copy: true }]}` to link a customer. The adjacent copy button copies only the identifier. Keep essential links in the details too, since identifiers give way on narrow screens.

<Props of="RecordHead RecordFact RecordNote RecordId" />

### PaneName

The name of an open object in its pane's head: while the object's own head (the first part of the pane) is in sight, the place shows what it holds, such as "4 von 12"; once that head scrolled away, the object's name stands there, cut with "…". Both share one place, so the head never moves. Put it in the head `Bar`'s `start` of a `Pane detail`.

<Props of="PaneName" />

### Cells

Two to four key statements side by side, with the area's colour; one under the other on the phone.

`Cells.Cell current` marks the current view with app tint and `aria-current`, with or without `href`. A short `count` shares the label row and reserves its room before the link chevron. Keep two to four key statements in `Cells`; put further figures in a named `Section` with `Facts` so the strip stays readable.

<Props of="Cells Cells.Cell" />

### Figures

`href` and `onNavigate` on `Figures` or a side figure link the number itself with a quiet “›”. A side figure with `status` keeps its state look and stays plain; `href` takes precedence over its separate `link`. Leave out `href` for a target already visible on this page, and link each target only once.

The head of a page whose question is a number: how many server errors in the last 24 hours, how many accounts. One figure in the figure step (600 30px/34px) with its label and a quiet line under it, optionally its short history as bars beside it with what they count between their first and last time (`trend`: `label` "Serverfehler je Stunde", `from`, `to`; on the phone only the times), and up to three figures at the end with a line between them. A figure with a `status` takes the state's colour after its dot, and `link` adds a quiet way to what it counts ("prüfen ›"). The figures stand 24 px on each side of the line between them, their label 12/20 above their value 18/24, as the approved statements draw them. A figure marked `wide` leaves in a pane narrower than 1180 px, where the figures move to 16 px and the lines stay between the figures shown. In a pane narrower than 600 px (the phone, or a narrow column beside a sidebar) the others stand under the main figure in equal columns, and a unit that does not fit beside its value goes under it. A value too long for its column breaks between its words there, and a state's dot stays before its first word.

`Figures.List` is the same figures on their own, for a statement that a screen ported from its mockup draws itself in a `Canvas` (its own main figure and words): place it at the end of the statement's row.

While the figures are on their way, set `loading`, as on `Cells.Cell` and `Facts`: a quiet bar lies on each value and on the quiet line, and the labels stay. Setting or clearing `loading` moves nothing: what is there keeps its room unseen under the bars (values, units, a state's dot, the quiet link and the short history), and a number's target is out of reach meanwhile. A value not there yet (`""`) is a short bar of its line, and so is a quiet line not there yet (`meta=""`), which keeps its one line also after loading. Values that come or change are text like any other: a longer one may take more room. Assistive technology finds "Wird geladen…" at each value; a refresh that starts once the figures are shown, such as after a filter changed, is said once in the page's polite region ("Konten: Wird geladen…"), while figures that come loading with the page are not said. In forced colours the bars keep their shape in the system's grey. `Figures.List` takes the same `loading`.

Use it only where the figure answers the question the page is for, once per screen, at its top. It is never decoration: a page without such a question starts with its `Section`s, and the key statements of a record are `Cells`.

<Props of="Figures Figures.List" />

### Section

A titled part with a count, at most two text buttons, a summary and one link to all of it at the end. On touch screens each action has at least 44 × 44 px of its own. On the phone one button alone keeps its words beside the title. Where both do not fit, the button takes a line of its own under the title, which keeps its words, and words longer than that line end in "…". Two buttons keep only their leading symbol, and their words stay their names.

<Props of="Section" />

### SectionSearch

Put `SectionSearch` in the `search` slot to filter one section. Escape clears the text, closes the field and returns focus to the search button.

<Props of="SectionSearch" />

Filter the rows from the same value you pass to the field. Type **ada** to show just Ada, then clear the field to restore both names.

```tsx
import { Empty, Row, Section, SectionSearch } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";

export function Members() {
  const [query, setQuery] = createSignal("");
  const names = ["Ada", "Sam"];
  const matches = () => names.filter((name) => name.toLowerCase().includes(query().trim().toLowerCase()));
  return (
    <Section
      title="Members"
      search={<SectionSearch label="Search members" value={query()} onInput={setQuery} />}
    >
      <For each={matches()} fallback={<Empty icon="search" text="No matching members" />}>
        {(name) => <Row lines={[name]} />}
      </For>
    </Section>
  );
}
```

### Group

What belongs together, framed: a head with a state, deeds and `meta`; `folded` when done.

<Props of="Group" />

### Band

One statement that stands out in a column, in a tone; free height and one line below.

<Props of="Band" />

### Facts

Labels with their values; `copy` for what people paste elsewhere, `mono` for keys and IDs, `inline` for one line. The sections of one record give their `Facts` `fixedLabels`, so all values stand on one edge; `quote` shows a person's own words, such as a customer's wish.

What belongs to one fact goes in its `end`: a small ghost pencil that changes it (`Button variant="ghost" icon="pencil"` with a label), a text button that adds to it, an amount or a time. Every end stands at the list's end edge, so amounts and pencils of all rows end on one line, and each value takes the room up to its own end: a wide amount in one row narrows no other row. An end adds no height to its row, and an amount stands on its value's line. A list without any end looks as before. On the phone, a list with `fixedLabels` keeps label, value and end on one line; without them, the label stands above its value and end.

`total` closes a calculation, such as net, VAT and gross: the sum stands strong under a line, and the amounts end on one edge. A row whose amount goes into the sum with a sign takes `sign: "+"` or `sign: "−"` (the minus sign, U+2212) and an amount without one: the sign stands quiet at the start of the amounts, under the signs of the other rows, and assistive technology reads "plus" or "minus". Rows without a sign keep their place.

<Example recipe="facts-total-sign" height="440" />

<Props of="Facts Fact" />

### Steps

The way of a thing in a few steps: done, the one running now, and those still to come. A late or overdue step uses `state: "late"` with a required `reason`, such as “14 days overdue”. It shows an amber warning instead of a completion tick. The reason is visible text, also read by assistive technology. The first `now` or `partial` step is the current step (`aria-current`). A step done in part, such as a part payment, takes `state: "partial"`: it is the running step, its blue ring holding a blue pie filled to its `share`, from 0 to 1, such as `12 / 30` (values outside are held at 0 or 1; without a share the pie is half full). Parts that follow each other, such as articles listed in part and sold in part, are joined by a dashed line, and only the first is current. Say how much in `meta`, such as “12 von 30 Artikeln”; `Steps` counts nothing itself, and a step done in full is `done`. A way that stopped and goes no further, such as a cancelled or refused delivery, ends with `state: "ended"` and a required `reason` in words that says how and by whom, such as “Storniert von der Kundin am 2. Sep.”; leave out the steps it never reaches. With `href`, a step's `meta` is a link, such as the number of the settlement it made. A way that continues in another document is a `Steps` of its own with its own `label` below it, not a group inside one way. A way runs across where every step's words stand whole on one line in its column, and runs down where they do not, such as in a narrow column beside a list or on the phone: then each step is a row with its dot, its words and its `meta` beside them, and the line joins the dots. The way measures its own words, so the same width keeps short words across and folds long ones; the page's script (`foldScript`) folds it before the first paint, so nothing moves as the page comes alive, and a new width or font folds it again. `share` and the dashed line between parts stay in both forms. A word longer than its row, such as a German compound, breaks inside its step where the page's language splits it (`<html lang>`, which a Cloud page takes from its locale; a browser without that language's dictionary breaks it anywhere), and the `meta` beside it keeps its words whole up to half the row. Never fold or rotate a way's words in an app's own CSS. The steps of a run (a workflow) take `vertical`: they go down at every width with their time under their words, a `failed` step red with a cross and the ones `skipped` after it quiet. Each step's mark says its state to assistive technology (“Erledigt”, “Teilweise erledigt”, “Beendet”, “Fehlgeschlagen”), and in forced colours the pie, the square and the running dot keep their shapes in the system's text colour. The state “Ways” of the deliveries example above shows them.

<Props of="Steps Step" />

**Moving from `ProgressPath`**

Import `Steps` and the `Step` type from `@k2b/ui/v2`. The `Steps` component in
`@k2b/ui` still numbers instructions. Give the progress list an accessible
`label` and pass the stages as `items`. Map completed stages to `done` and
future stages to `next`. Use `now` only when a stage has actually started.

```tsx
import { Steps, type Step } from "@k2b/ui/v2";

const stages: Step[] = [
  { label: "Packed", state: "done", meta: "Nov 7" },
  { label: "In transit", state: "now", meta: "Tracking 418", href: "/tracking/418" },
  { label: "Delivered", state: "next", meta: "Expected Nov 9" },
];

<Steps label="Delivery of order 418" items={stages} />
```

Move the text from `detail` to `meta`. For a link, put the destination in
`href`. Keep other controls or rich content beside the list. Each state
supplies its own symbol and translated name, so omit the old `icon`.

### Digest

The newest few on a first page, without lines: date, number with state, and one sentence. An entry uses two type styles: the number and a word stressed in the sentence in 600, the date, the state and the rest of the sentence in the row's 13 px regular; the date is quiet by colour, the state by its toned sign and word.

<Props of="Digest DigestEntry" />

## Not in v2 yet

Nothing is known to be missing for records. If a record needs something these parts cannot show, use the nearest part and write `// k2b-ui gap: …` at that place.

## Do and don't

### Do

- Give a record's page `RecordHead` as its pane's `head`, with its facts and its areas in `tabs`; in a list's detail, put it in the head `Bar start`.
- Show what needs this person first (`Row yours`, `Chip yours`) and the history after.
- Mark one area with one colour, the same in cells, sections and groups.
- Let a part that loads on its own show its state in its own section.

### Don't

- Put a `Group` in a `Group` or in a `Band`, or draw a line inside one.
- Mark "you are next" with a red badge; use `Chip yours`.
- Use a `Band` for a message with a title and deeds; that is a `Notice`.
- Add a second primary for the record; its deeds are section and group actions.

## Next

[Content](/en/ui/v2/content)
