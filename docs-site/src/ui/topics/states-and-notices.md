---
thumbnail: states
---

# States and notices

What a place shows when its data is not simply there: nothing yet, nothing behind a filter, still loading, failed to load. Each state stands where the data will stand, with one way out, and nothing above it moves. A `Notice` says what a person must know or do.

## The states of a list

Incoming goods of a workshop. Switch the state: "Empty" and "Filtered" are two different sentences with their own way out, "Loading" holds the place of the four rows that usually come, and "Failed" offers "Erneut versuchen" in the place of the rows. "Problem" is a scale that does not answer, something a person must fix, while the list stays. "Reconnecting" is a live connection that retries on its own: it says so in the status row, without a button.

<Example recipe="states" height="440" default="Rows" />

Every state keeps these rules:

- **In place.** The state stands where the rows will stand. The head and the status row stay; only the place of the data changes.
- **No layout shift.** `Loading` gets as many `rows` and the same `lines` as the rows that usually come, plus `lead="mark"` or `lead="avatar"` when they have a lead, so nothing moves when they arrive. A `Table` takes `loading` and `empty` itself and keeps its head.
- **A way out.** `Empty` names the one next deed ("Einlieferung erfassen", "Filter zurücksetzen"); `Failed` loads again. A failed load has "Erneut versuchen" in two places: `Failed` where data never loaded, and a `Notice` beside content that stays.
- **The right sentence.** "Heute ist noch nichts angekommen." is not "Keine Einlieferung an Tor 2.": say whether nothing exists or the filter found nothing.

## Empty, failed or notice?

### Empty

- The data loaded, and there is nothing (yet), or nothing that matches the filter.
- One sentence and one way out; a second, quieter one only when a person often needs it, such as "Ganzes Notizbuch zeigen" after "Filter zurücksetzen".
- A place that holds nothing because something went wrong or waits, and that cannot be loaded again from there, such as an error page: `tone="bad"` or `tone="warn"` colours its sign. It shows no retry; that is `Failed`.

### Failed

- Data that never loaded, in the place of that data.
- Its sentence says what stays as it is; its button loads again.

### Notice

- Something a person must know or do while the page works on: a device that does not answer, a conflict, a waiting approval.
- A failed refresh or "load more" beside content that stays: a band with "Erneut versuchen" in `actions`, above the content or after the last row. It stays, also while its retry runs, until a read works, so nothing moves.
- It names the deed ("Schlüssel prüfen"); `tone` says what it is: `bad`, `warn`, `note` or `ai`.
- Without a title, the sign and any deed beside the text align with its first line, including when the message wraps. On the phone, a deed below the text leaves the sign beside the first line. A short band keeps its words vertically centred.
- In a reading column, such as the summary by AI or an internal note above a conversation, it stands as a card with `inset`: on the text edges, framed all round in its tone over its tint, rounded like a control. A card whose title says what it is, such as an internal note, takes `icon={false}`: its words start at its inner edge. Elsewhere it is a band from edge to edge with a line under it.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### Empty

Nothing to show (yet): a round sign, one sentence, the way out, and at most a second, quieter one after it.

<Props of="Empty" />

### Loading

Skeleton rows where the list will stand, as high as the rows that will come. Set `lead="mark"` or `lead="avatar"` to reserve the real lead size and text edge at every width; omit it for rows without a lead.

<Props of="Loading" />

### Failed

Data that never loaded, with "Erneut versuchen" in the language of the page.

<Props of="Failed" />

### Notice

A band with a sign, a sentence and its consequence, and at most two deeds; a deed that cannot be taken now is `disabled`, and the sentence says why.

<Props of="Notice" />

### ErrorScreen

A whole page that could not open (403, 404, 5xx), alone in its pane and without a head: the code large as an outline, alone, then the title, one sentence and two ways out in the middle of the page, and a quiet foot such as the waiting game. With `compact` it stands in a narrow column of words, such as the Empfang frame of a page outside the shell: at the column's start, the code smaller, the title in the lead size and the ways out over the column's whole width. `ErrorScreen.Invite` draws the key its words name as a key cap when given `keyCap`, such as "Leertaste".

<Props of="ErrorScreen" />

## Not in v2 yet

A placeholder for content that is no list, such as `Facts` or `Cells`: `Loading` draws rows only. Until it ships, use `Loading` with the lines that come closest, and write `// k2b-ui gap: loading facts` at that place.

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
