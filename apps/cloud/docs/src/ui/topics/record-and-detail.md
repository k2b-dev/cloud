---
thumbnail: record
---

# Record and detail

One thing with everything about it: a customer, a contract, a delivery. The record's name stands in the head, its areas are tabs, and what needs a person comes before its history.

## A record, first tab

A customer file: `RecordHead` in the head, the areas as `Tabs` over the pane, a pinned note and the key statements in `Cells` across both columns, then the main column beside an info column. "Upcoming" comes first, the history after. Switch the state: the history loads on its own, so its state stands in its section and the rest of the record stays.

<Example recipe="record" height="640" default="Customer" />

## A tab with groups

The deliveries of the same customer. A `Band` in a tone carries the one statement of the tab; each delivery is a `Group` with its way as `Steps`, a small table and its facts. A finished delivery is folded to its head.

<Example recipe="record-groups" height="640" default="Deliveries" />

## A head that scrolls away

A record with a tall head, its facts and its problem: with `Pane headScrolls` the head stands first in the column and scrolls with it. Once it has gone, its line stays over the pane's top: the sign, the name, the facts that fit and the same actions, with no sign of a problem or a note beside the name, and the tabs stick under it. Nothing jumps, because the head never changes its height. On the phone the head scrolls away whole and no line comes: the way back stays and carries the head's actions at its end as square symbols, room for two and "…". An action or a fact the phone does without is marked `wideOnly` (`Button wideOnly`, `Menu wideOnly`, `RecordFact.wideOnly`), and the app keeps it in its "…" or its foot; nothing gives way on its own, and while developing the pane warns of more actions than fit. Scroll the example.

<Example recipe="record-scroll" height="640" default="Delivery" />

### A head over a large table

A record whose column holds a large table that scrolls itself (a `Table sticky`, or a windowed `Table virtual` that is alone in the column) needs no prop: on a wide screen its `RecordHead` gives way to the rows as they scroll, pixel for pixel, down to its line of 60 px with the sign, the name and the actions. The quiet line, the facts, the way (`steps`), the problem and the note fade out by half the way, the sign goes from 40 to 32 px and the name from 18 to 16 px. The head's `tabs`, the pane's `status` (such as a `FilterBar`) and the table's column head stand under it; scrolled back to the top, the head stands whole again. The rows move with the finger and nothing jumps. The server draws the whole head, so the first frame is the same with and without script. With less motion, the head on a wide screen stays as it is. On the phone the head, its tabs, the `status` and the way back scroll away with the rows, pixel for pixel, and come back with them, so the rows get the whole screen; this follows the finger and does not animate, so it holds with less motion too. A drag on the head moves the rows, its actions, links and tabs stay pressable, and the focus that comes to a part that went up brings it back into sight. A phone's sheet (`phone="sheet"`) keeps its head with its grip. Use `Pane headScrolls` instead for a column that scrolls as a whole.

The table can share its column with other content, such as a search field or a notice above it. That content and the table stand directly below each other, under the head. A `Table sticky` still scrolls itself: the head gives way to its rows as above, and the content above the table moves up with the head's lower edge and stays. So the rows can be read in a low window too, such as a phone on its side. A `Table virtual` scrolls with its column instead: the head stays whole on a wide screen and scrolls away on the phone. The column head and the row of the current group stay in view in every case. The pane reads this from the layout while the page is open: the head can arrive after the table or give way to the head of another record, and content that is hidden or has no height does not count. When content above scrolled rows comes or goes, the rows stay where they are on the screen. A line below the table counts as content for a `Table virtual` only. With two large tables in one column, each `Table sticky` scrolls in its own part, which has room for at least four rows, and each `Table virtual` stands in full height and scrolls with the column. The head then stays whole on a wide screen and scrolls away with the column on the phone.

### Page through a list

A record opened from a list can page through it with `RecordHead pager`: "‹ 3 of 17 ›" stands before the actions, "3 of 17" leads back to the list, and the two steps open the record before and after. The app gives the place (`index`, counted from 1), the `total` and the addresses (`list`, `prev`, `next`), each with an `onNavigate` where it opens records in place. On the first and the last record the missing step stays, disabled, and the place of "3" is as wide as the largest place, so nothing in the head moves from record to record. ← and → page as well: never in a field, a dialog, a menu, a listbox, on a tab or a `SegmentedControl`, or in another part that moves with arrows itself (a choice, a slider, a grid), never with a modifier, never on a held key and never while an input method composes, one press for one record. They page the nearest paged record around the focus (a record inside another, such as a position in a delivery, pages itself); with the focus on the page itself only a page's one pager takes them, so of two paged records side by side only the one a person works in moves. The line of a head that scrolled away carries the pager too. On the phone only the two symbols stand: in the head, or, where the head scrolls away, at the end of the way back before the actions, which keeps room for them. Choose the state "Paged".

## Section or group?

### Section

- A titled part of the page: "Upcoming", "Activity", "Contact". A long title, such as a question, wraps.
- `meta` adds a quiet note after the count, such as the day of a day list ("Today 5 Mon 30 Nov"). Where the line has no room it is cut with "…" before the actions, which keep their place.
- Rows, `Facts`, a `Digest` or groups stand directly in it.
- One line at its end, none under its head or between its entries.

### Group

- What belongs together inside a part: one delivery, one thread.
- A frame with a tinted head, no line inside, `folded` when it is done.
- Never in another group and never in a `Band`.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code. The record's areas are [Tabs](/en/ui/v2/frame).

### RecordHead

Use it at the top of a page or pane that shows one thing: a customer, an invoice, a delivery. It says what is open and holds its actions. It has two forms:

- As the `head` of a `Pane` it is a full head with facts, progress and tabs. This is the usual form.
- In the `start` of a head `Bar` it is one line with the name, `kinds` and `ids`. Put the actions in the `end` of the `Bar`.

Give a person an `avatar`, and a thing or a place a `mark`. Show up to about four `facts`, and put the rest in [Facts](/en/ui/v2/record-and-detail/facts) on the page.

#### Details

**In a pane**

- **Actions:** pass `Button`s and a `Menu`. When they do not fit beside the name, they move into a “…” menu, the last one first. Buttons with an icon show only the icon on a phone, so give each one an icon. An action that must always keep its words, such as “Revoke” for a shared link, goes in `deeds`. The close button of a detail pane gets `closes`; on a phone the way back replaces it.
- **Write `actions` and `deeds` as JSX in the prop.** The head may draw them twice, for example in the line that stays after scrolling. An element stored in a variable can only be in one place.
- **Second line:** `meta` takes text or a link, such as `meta={<Text href={customer.url}>{customer.name}</Text>}`.
- **Long names** wrap between words. `clampName` limits them to two lines; the full name stays in the heading and its tooltip.
- **Facts:** mark one amount or count with `lead`, and pass it as a string or a number. A fact with `wideOnly` is missing on a phone, so show it elsewhere too.
- **Progress:** `steps` takes the props of [Steps](/en/ui/v2/record-and-detail/steps). Use it when the progress is the state of the whole record.
- **Problems:** `note` has a title, a sentence and one action. `problem` is a single line. Use one of them.
- **Paging:** `pager` adds “previous” and “next” for a record opened from a list. Leave out `prev` on the first record and `next` on the last.
- **Side panels:** `compact` brings the parts closer together.
- **Focus:** when the keyboard opens a detail, move focus to its name, so a screen reader says what opened: `document.querySelector<HTMLElement>("h1[data-k2-name]")?.focus()`. The Tab key never stops at the name, and it draws no focus ring. This also works for a head in a bar.

**While scrolling**

- To let the head scroll away, set `headScrolls` on the `Pane`. A line with the name and the actions stays, but only text and numbers from `meta` and `facts` are repeated there.
- If columns in a `Pane.Split` scroll below the head, set `condense` instead. The head then becomes one line with the name, the main action and “…”. `brief` adds one short value to it, such as the open amount.
- Never use both. A head above a large table that scrolls itself needs neither; it shrinks by itself.

**In a bar**

- On a phone, `ids` are hidden and `kinds` give way to the name. Show both in the page's `Facts` as well.
- An entry in `ids` can be a link and have a copy button: `{ label: "Customer", value: "K7R2M", href: customerUrl, copy: true }`.
- The name takes one line. `wrap` lets it use more, and the head grows with it.
- `compact` makes the name smaller for a side panel. `switcher` puts a `Menu variant="text"` right after the name, such as the thread of a chat.

<Props of="RecordHead RecordFact RecordNote RecordId" />

### PaneName

Use it in the head of a detail pane whose content starts with its own title, such as an open task. While that title is visible, the head shows the `children`, for example “4 of 12”. Once the title has scrolled away, the head shows the `name`.

A record with a [RecordHead](/en/ui/v2/record-and-detail/record-head) does not need it: use `Pane headScrolls` there.

#### Details

- Put it in the `start` of the head's `Bar`.
- It watches the first element in the pane. That element must contain the title; a notice above the title would switch the name too early or too late.
- Keep a real heading in the content. Assistive technology finds the name in the head only while it is visible.
- Both texts share one place and end in “…” when they are too long, so the head never moves.

<Props of="PaneName" />

### Cells

Use it at the top of a record for the two to four statements people open it for: what is due, what is active, until when a contract runs. For more values use a [Section](/en/ui/v2/record-and-detail/section) with [Facts](/en/ui/v2/record-and-detail/facts). If people open the page to read one number, use [Figures](/en/ui/v2/record-and-detail/figures).

Write each `value` so that it makes sense on its own: “2 requests”, not “2”.

#### Details

- **Link:** `href` makes the whole cell clickable. The label is the link, so the value may contain its own button or link.
- **Current view:** when the cells switch between views, mark the open one with `current`.
- **Colour:** use the same `color` for an area here, in its sections and in its groups.
- **Loading:** draw the cells at once with their labels and set `loading`. The value may still be empty. When you load again, keep the old value, and nothing moves.
- In a narrow pane and on a phone the cells stand below each other.

<Props of="Cells Cells.Cell" />

### Figures

Use it once, at the top of a page that people open [to read this number](/en/ui/v2/rules#numbers), such as the balance of an account or the result of a report. For the key statements of a record use [Cells](/en/ui/v2/record-and-detail/cells), and for a page without such a question start with its first [Section](/en/ui/v2/record-and-detail/section).

#### Details

- **Links:** `href` links the number to the page that explains it, such as the bookings behind a balance.
- **Side figures:** up to three. One with a `status` cannot be a link itself; give it a `link` with its own words, such as “check”. If a figure has both `href` and `link`, only `href` counts.
- **Less important figures:** `wide` hides a figure when the pane is narrower than 1180 px, so never put something there that people need.
- **History:** the `label` of `trend` says what one bar counts, such as “Balance per day”. It is hidden on a phone.
- **Loading:** pass `""` for a value or a `meta` you do not have yet, and set `loading`. When you load again, keep the old values: they reserve their room, so nothing moves. Assistive technology announces only such a repeated load.
- **Only the side figures:** `Figures.List` draws them without the large number, for a statement you lay out yourself.

<Props of="Figures Figures.List" />

### Section

Use it for every titled part of a page: “Upcoming”, “Activity”, “Contact”. Put `Row`s, `Facts`, a `Table`, a `Digest` or `Group`s directly inside. For one thing with its own state inside such a part use a [Group](/en/ui/v2/record-and-detail/group).

A section draws its own line at the end, so add no dividers or cards around it.

#### Details

- **Actions:** at most two. Give each an `icon`: with two actions, or one beside a search, a phone shows only the icons. The words stay as their name.
- **Link to everything:** `more` is the one link at the end, such as “All invoices”. Do not repeat it in the head.
- **States:** while the content loads, is missing or has failed, put `Loading`, `Empty` or `Failed` inside. The title stays, and so does the rest of the page.
- **Folding:** pass `open` and `onOpenChange`. Without `onOpenChange` there is no fold button. Decide this when you create the section; adding it later has no effect.
- **Heading level:** the title is an `h2`, inside a `Dialog` an `h3`. Set `level={3}` in a pane whose own title is an `h2`.
- **Wide panes:** `measure` keeps a short list at reading width, so its amounts and buttons stay near its words.
- **Anchor:** `id` lets a link lead to the section. It must be unique on the page.

<Props of="Section" />

### SectionSearch

Use it to filter the rows of one section that are already loaded. Pass it as `search` to a [Section](/en/ui/v2/record-and-detail/section). To search a whole list or a page, use the search of its [FilterBar](/en/ui/v2/filter-sort-group/filter-bar).

It only reports the words. You filter the rows with the same `value`, and show an `Empty` when nothing matches.

#### Details

- The field opens in the head of the section, over its title, so nothing below moves.
- It stays open while it contains words. Without words it closes when the focus leaves.
- Escape clears the words, closes the field and returns the focus to the search button. A dialog around it stays open.
- If you start with words, for example from the address, the field is already open in the page the server sends.

<Props of="SectionSearch" />

### Group

Use it inside a [Section](/en/ui/v2/record-and-detail/section) when several things each have their own content and state, such as three deliveries with their progress. If one or two lines per thing are enough, use `Row`s.

Never put a group in another group or in a `Band`.

#### Details

- **State:** `state` takes a `Chip`, or an icon with a word. For something that is finished, choose a quiet one.
- **Actions:** at most two in `actions`; the rest goes in `menu`. `menu` needs a `label` and its `items`.
- **Folding:** `folded` starts the group closed, for example when a delivery is done. The group then opens and closes by itself. Changing `folded` later does not close it.
- **Content:** `Text`, `Steps`, a small `Table`, `Facts` or rows. Leave out dividers; the group separates its parts with space.

<Props of="Group" />

### Band

Use it for the one statement on a page that everyone should read first, such as “The next bill is due on 15 December”. It reaches from edge to edge of the pane.

For a message with a title and actions use a [Notice](/en/ui/v2/states-and-notices/notice). For several values side by side use [Cells](/en/ui/v2/record-and-detail/cells).

#### Details

- Choose a `tone` only for its meaning: `yours` when this person has to act, `warn` when something waits, `bad` when something went wrong, `ai` for text the assistant wrote. Without a tone the band stays plain.
- Always say the meaning in words as well. The colour alone is not enough.
- Rows, facts and fields inside draw no lines of their own.
- `print` prints only the band without the page around it, such as a legal text.

<Props of="Band" />

### Facts

Use it for the details of one record: phone number, customer ID, payment terms. Put it in a [Section](/en/ui/v2/record-and-detail/section). For the few facts that sum up a record use the `facts` of its [RecordHead](/en/ui/v2/record-and-detail/record-head), and for many records with the same fields use a [Table](/en/ui/v2/lists-and-tables/table).

Add `copy` to values that people paste elsewhere, and `mono` to keys, IDs and addresses. A long `mono` text breaks after its signs, such as `/`, `.` or `_`, and not inside a word.

#### Details

- **Editing:** put a small button in the `end` of the fact: `end={<Button variant="ghost" icon="pencil" label="Change phone number" />}`. The ends of all rows line up. `end` has no effect with `inline` or `total`.
- **Action as the value:** a text `Button` or a `Menu` with `flush` starts where the other values start and stands on the line of its label.
- **Several sections:** set `fixedLabels` on every `Facts` of the record, so that all values start at the same place.
- **Calculation:** pass the result as `total`. Give an amount that is added or subtracted its `sign`, and write the amount without one. Use the real minus sign “−” (U+2212), not a hyphen; the type accepts nothing else.
- **Quotes:** `quote` marks a person's own words, such as a customer's request.
- **Picture:** `media` shows a photo or a map beside the values, and above them in a narrow place.
- **Loading:** pass the labels at once and set `loading`. Give each fact that will have a copy button a `copy`, even an empty one, so nothing moves later.

<Example recipe="facts-total-sign" height="440" />

<Props of="Facts Fact" />

### Steps

Use it for something that passes a few known stages: an order, an invoice, a workflow run. Only show stages that people know and care about, usually three to five. For a percentage use a [Progress](/en/ui/v2/states-and-notices/progress); for a list of what happened use a [Digest](/en/ui/v2/record-and-detail/digest) with `timeline`.

#### Details

- **Current step:** the first step with `now` or `partial`. Use `now` only when the stage has really started.
- **Partly done:** use `partial` with a `share` from 0 to 1, such as `12 / 30`, and say it in `meta`: “12 of 30 items”. The component does not count for you. When everything is done, use `done`.
- **Late or stopped:** `late` and `ended` need a `reason` in words, such as “14 days overdue” or “Cancelled by the customer on 2 Sept”. After `ended`, leave out the stages that are never reached.
- **Workflow run:** set `vertical` and use `failed` and `skipped`.
- **Link:** `href` turns `meta` into a link, such as the number of the invoice that a step created.
- **Width:** the steps stand side by side when their words fit, and below each other when they do not. This happens by itself; do not write CSS for it. A page outside Cloud needs `foldScript` in its `<head>`, so that nothing moves while it loads.
- If the process continues in another document, use a second `Steps` with its own `label`.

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

<Props of="Steps Step" />

### Digest

Use it to show the latest few things on an overview, or the history of a record. Put it in a [Section](/en/ui/v2/record-and-detail/section), newest first, and link to the complete list with the section's `more`. For the complete list itself use a `List` or a `Table`.

It takes one of three kinds of content:

- `items`: dated things with a number, a state and one sentence, such as the latest orders.
- `activity`: who did what and when. `timeline` connects the entries with a line.
- `children`: plain `Row`s whose second line is a sentence.

#### Details

- Write one sentence per entry and make only its most important word strong: `<Text weight="strong">tomorrow</Text>`.
- **Who:** set `actor` to the person's name. `actor: null` stands for something that happened automatically; without `actor` nobody is named.
- **Time:** pass the readable text as `time` and the ISO value as `at`.
- **More to read:** `detail` is a function that returns the hidden content. It runs only when someone opens the entry. The entry then shows an arrow, with `count`, the number of changes behind the entry, before it.
- **Refreshing:** give each activity an `id`, so an open entry and the focus survive when new entries arrive.
- **Days:** a history by days is one `Digest` per day with `day="Today"`. The day stands quiet over its entries, without a line, and names the list. Do not wrap each day in a `Section`.
- **Long histories:** draw each entry of a virtual list with `Digest.Event`. Its groups look like the days.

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
- Use a `Band` for a message with a title and actions; that is a `Notice`.
- Add a second primary for the record; its actions are section and group actions.

## Next

[Content](/en/ui/v2/content)
