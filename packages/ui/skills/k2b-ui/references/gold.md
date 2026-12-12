# The 12/10 bar and the gold references

A mockup is shown to the maintainer only when it clears this bar. "Clean
but ordinary" is a 9, an MVP, and does not go out. A 12/10 screen is
visibly clearer than what exists today, carries its app's identity, and
is as dense as the references below without being busy.

## The bar, point by point

Check each point against your own images before you show anything. One
miss means it is not ready. Points 1, 5, 6, 7, 8 and 9 are checks with a
yes or a no (look at the image, count, measure). Points 2, 3 and 4 and the
self-review are judgement: your rating prepares the review, the reviewer
decides.

1. **Brief.** A written screen brief: who uses it for what, the three most
   important things ranked, the eye path, and what 390, 1024, 1440 and
   1920 px show ([the look](look.md#1-write-the-screen-brief)).
2. **One hero with real data.** The one figure or statement that answers
   the screen's question stands first: at the top of the list column, or of
   the page when there is no list (a head that only names the place is left
   out). It comes from data the app really has, with its real trend where
   one exists (a small chart beside it: about 32 px high in a list column,
   up to 56 px in a statement across the page); no chart that answers
   nothing. When its data failed to load
   it says so ("–", "Stand unbekannt"), never an old number.
3. **Identity.** The app's colour where it means something (hero, the
   open object's tinted head, the selected row, the active nav entry);
   every thing has its sign (a mark in its kind's colour, a person's
   avatar). Grey only where nothing needs a look. A new app picks its
   colour away from primary blue (`--k2-blue`), AI plum (`--k2-ai`), and
   the state greens, ambers and reds (`--k2-ok`, `--k2-warn`, `--k2-bad`).
   Free hue families to test are teal/turquoise, cyan, olive, and copper/brown;
   keep them visibly apart from the reserved tones, also the yellow note
   and orange draft inks. These are candidates, not a named v2 app palette:
   `v2.css` has none. Test both ink and tint in light and dark. A 7 % tint
   of a hue near blue reads as `--k2-blue-tint`, even if its hex differs.
   An app needing meaning colours uses state colours for states and the
   chart palette for data series (`--stdlib-chart-c1` through `-c8` in the
   chart stylesheet, not v2 tokens); its app colour never gets a second
   meaning. Apps that already have
   their colour keep it (Mail's blue, Notebooks' amber in the references).
   The starter's teal is an example to replace. Each list shows the shape
   of its data in one column: over time (bars, ticks per day) or as a part
   of a whole (ticks per item, a meter), never two pictures in a row; in a
   list row the picture is at most 72 px wide and gives way before the name.
4. **Density like the references.** The numbers of [the look](look.md)
   (rules 4, 5, 8, 9): the five type steps, a 20 px edge (16 on the phone),
   a table row normally one line, a list beside its open detail two lines (name,
   then meta), the tinted object head. More information per screen than
   today. No half-empty pane, no field stretched across a wide page, no
   card holding a single line. Each row has one shared text baseline per
   line and at most two type styles (font, size, weight). Colour carries
   quiet and state inside them; an accent is colour OR weight, never both.
   Codes (`B-05-1`, `EP-2023`) use the row font
   and size with proportional figures, units the same size, only quiet, icons
   centred on the text. Table names get free width first, then lose a
   secondary column, then wrap between words: two lines are the aim, a
   longer name wraps and is never cut (look rule 4). Table amounts
   default to plain tabular numbers; `Chip amount` normally marks one
   head/headline amount. An approved money-direction language may use
   row-weight amount chips, never larger, with `--k2-amount-in` /
   `--k2-amount-out` and out `variant="mark"` ([look rule 4](look.md#4-rows-keep-one-height)).
   `shoot.mjs` warns on baseline drift over 0.5 px
   or more than two styles; mono is for a `Facts` value read/copied sign by
   sign. A red 500 state beside a 600 name and a 12 px mono code fails this
   bar.
5. **SSR first, then every state, drawn.** The server fills every initial
   table, list and record; no first-paint loading screen. Empty (says what
   comes and how), later loading (in the result's shape, no spinners; [refetch, load-more
   and empty rules](look.md#loading-without-real-content)), failed (in place, with one way
   to try again), and the worst case: long names, unbreakable addresses,
   a thousand rows, huge numbers (a number is never cut: its column takes
   the width of the largest value it can hold, and the text beside it gives
   way). Every number on the screen agrees with
   the state (an empty list has no hero of 6), and with no list there is
   no open entry: the detail says what comes next instead.
   A data area being replaced has only placeholders: no real labels, numbers,
   buttons, pagination or group heads; late bands reserve their space.
   `shoot.mjs` warns on visible real content in loading panes and compares
   marked anchors with default at the same width/theme/detail mode.
   For empty/failed states the hero keeps only its number and one short
   word; `Empty`/`Failed` owns the sentence and one way out.
6. **Rhythm, clean and flat.** 1 px lines in two weights: the clear line
   (`--k2-line`) between regions, sections and groups, the quiet line
   (`--k2-line-subtle`, n100) between rows, none under the last row and none
   inside one thing. Text-edge gaps before a group head are ≥ 1.5 × the
   median row-to-row text gap, after it ≤ 0.75 ×; see look rule 6 for
   padded `Row` and centred 44 px table examples. List group heads stay
   43 px high; actions are quiet text links, no buttons or hint lines inside.
   Detail sub-heads have 16/4 spacing. Hero padding and section
   heads are the primitives' (`Band` 12/12, `Figures` 16/16; look rule 9).
   `shoot.mjs` warns when a list's group heads (`data-v2="ListGroup"`) do
   not part with a visibly stronger line, miss either text-gap ratio, or
   differ in height by more than 1 px (rows marked `data-v2="Row"`). No box in a
   box, no shadow except on what floats, no coloured stripe at a box's
   edge, no gradient. The state colours (green, amber, red) only for
   state, the filled blue only for the one primary action, the app colour
   only for identity (point 3):
   OK standing on its own is normal: a quiet grey dot and its word (inside a chip with a ground the dot keeps the
   chip's green; an unread or new mark is a signal, not a state); a problem has a coloured dot with its word in
   that colour (a state column in a table is fine as dot and word, a pill in
   every row is not). Only the open row is tinted.
7. **Nothing moves.** Within a state nothing jumps: a loaded image, an
   opened menu or a row's action appearing never shifts the layout, and
   heads and status rows keep their height. Different data in another state
   (no exceptions when the list is empty) is not a shift.
8. **Every width is designed.** 390 is not the desktop squeezed: one pane
   at a time, two-line rows, the main action reachable, and menu, location
   and views in ONE 44 px head (look rule 11). Long nav folds rare entries
   per group, keeps the active child visible and never repeats entry names;
   group labels have no description or worded action (look "Long navigation").
   Creating several kinds of one draft uses a contextual `Nav primary`
   label without an `items` chooser; change the kind inside the draft.
   `items` only lists actions that create different resources. 1920 uses the room
   for a second detail column or a context column, never a wider list.
   Section tabs precede link tabs, with one quiet divider (`Tabs links`
   draws it). A link's explicit
   `endIcon` normally is `arrow-up-right`; choose another when that arrow
   already means something in the domain. A pairing selection uses the
   whole-row blue `Row select` tint, no added border; its checkbox is part
   of the primitive, distinct from an open record or a completed task.
9. **Real fonts.** Screenshots after `document.fonts.ready`; a mockup in a
   fallback font is not reviewed.

## The self-review before showing

Put your 1440 and 390 images next to today's version of the screen (the
production screen, or the current version of the mockup; for a new screen,
the closest screen the app has today; with neither, the starter in the same
state) and next to the gold references at the same width. Answer honestly:

- Is it **visibly clearer** than today's version? Can a person see in three
  seconds what the screen is for and what needs them? If not, it is an MVP:
  rework it, do not show it.
- (Taste) Next to the gold references at the same width, which one would
  you rather use? Where the reference wins, name the difference and close
  it.
- Rate it: 12 only when every point above holds; clean but ordinary is 9;
  anything with a broken point is below 9.

## Rhythm: before and after

The same list, flat and with rhythm. Left: every line the same quiet grey
and group heads with no more air than a row, in small quiet type, so groups
and rows run together. Right: the group head carries the clear line, the text-edge ratios of look rule 6
and its own weight; the rows part with the quiet line; the list's head
block (statement, exceptions, toolbar) has one clear line under it.

![A flat list: groups and rows part alike](../gold/rhythm-before.png)
![A list with rhythm: clear lines and air before each group](../gold/rhythm-after.png)

## Gold references

Approved mockups that cleared the bar, from windows of 1440 and 390 px
(the note shows its frame without the window's edge). Copy their
rhythm, not their content. Two things in the mailbox are Mail's own and
are not copied elsewhere: three-line rows (a message needs sender, subject
and preview) and the edge on the open row.

### A mailbox: list and open conversation

![Mail mailbox at 1440 px](../gold/mail-mailbox-1440.png)
![Mail mailbox at 390 px](../gold/mail-mailbox-390.png)

- **The hero answers the question.** "5 brauchen dich heute" with the
  incoming mail of 14 days as a small chart. That is the first thing the
  eye lands on, and it is a number the person acts on.
- **Rows carry identity and only the exceptions.** An avatar in the
  sender's colour, a bold name for unread mail, a quiet preview, and a
  word at the end only where it matters ("Wartet 2 T.", "Entwurf").
- **The open item has a tinted head with facts.** State, assignee, link
  and tags stand as label and value pairs, with the actions in reach. The
  AI summary and the internal note are quiet toned boxes, not cards in
  cards.

### Settings of a policy: rows, a default, a context column

![Code policy settings at 1440 px](../gold/code-policy-1440.png)
![Code policy settings at 390 px](../gold/code-policy-390.png)

- **Settings are rows, not a form letter.** The label and a one-line
  explanation stand on the left, the value on the right at a fixed width
  as one connected choice. The page reads in seconds.
- **The default is one connected row of choices with hints.** Exceptions
  per group are one quiet line with a link, not a second form.
- **The side column earns its place.** "Zuletzt geändert" says who changed
  what and when; sections are split by one line, and nothing is boxed.

### A note: room for the content, one floating tool

![A note at 1440 px](../gold/notebooks-note-1440.png)
![A note at 390 px](../gold/notebooks-note-390.png)

- **Maximum room for the content.** There is no head that only repeats the
  place: the note starts with its title, and the sidebar shows where you
  are.
- **One floating pill instead of toolbars.** Format, mode, who is here
  and details sit in one pill over the bottom edge, and the text keeps room
  so its last line never hides under it.
- **Quiet identity.** The app colour appears only in the active nav entry
  and in links; tables and checklists read as content, not as chrome.
