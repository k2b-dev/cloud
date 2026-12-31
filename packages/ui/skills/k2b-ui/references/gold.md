# Visual review

## Review checklist

Use this list before approval and again on the port. Compare each frame
with its brief and [design rules](rules.md#before-building-a-screen).

- Can a person complete the main task and find established workflows?
  Check creation on both desktop and phone, open a record and return.
  Look for duplicate titles, actions, counts and unnecessary copy.
  Look for a [number above a list](rules.md#numbers-above-a-list).
- Check [geometry](look.md) with long labels and large values. Trace the
  left edge through the detail. Check wrapped titles and completion controls.
  Compare dialog and confirmation margins at the sides and bottom.
- Inspect baselines, quiet dividers, type roles and colour in both themes.
  Check the first and later group heads. Look for doubled lines and grey
  bands. Keep data pictures within their primitive's width.
- Compare search, grouping and selection with [list queries](list-queries.md).
  Do filters keep their place through selection? Can they see every
  tag and reach each row action by keyboard and touch?
- Exercise the [states](data.md). Compare loaded and loading geometry.
  Check the centred motif and sentence. For no matches, check `search`
  or `filter`, the underlined action and the controls above. The empty
  preview and divider disappear. Trigger a failure. Check the underlined retry.
  Ensure focus, input and selection survive.
- Tab through every control, also at the edge of a scrolling area. Each focus
  ring shows whole.
- Compare a screen people use every day with the [pictures below](#gold-references).
  Correct values on a plain admin layout are not enough.
- Inspect previews and the lightbox. Check the last row, floating actions,
  narrow columns, open overlays and scrolling at each width.
- Record unresolved differences. Follow [Before handoff](seeing.md#before-handoff)
  for the comparison procedure.

## Rhythm: before and after

The same list, flat and with rhythm. Left: every line the same quiet grey
and group heads with no more air than a row, in small quiet type, so groups
and rows run together. Right: the group head carries the clear line, the text-edge ratios of look rule 6
and its own weight; the rows part with the quiet line. Check [current dividers](look.md#6-two-line-weights).

![A flat list: groups and rows part alike](../gold/rhythm-before.png)
![A list with rhythm: clear lines and air before each group](../gold/rhythm-after.png)

## Gold references

Use these pictures for the details named below. The [rules](rules.md#before-building-a-screen)
and [measurements](look.md) govern new screens.

### A mailbox: list and open conversation

The large number and its chart above the list are no longer used. The tab has
the count, see [numbers above a list](rules.md#numbers-above-a-list). Use these
pictures only for the rows and the open conversation: sender, subject and
preview read together, and unread mail stands out by weight. Apply current
navigation, action, colour and state rules.

![Mail mailbox at 1440 px](../gold/mail-mailbox-1440.png)
![Mail mailbox at 390 px](../gold/mail-mailbox-390.png)

### Settings of a policy: rows, a default, a context column

![Code policy settings at 1440 px](../gold/code-policy-1440.png)
![Code policy settings at 390 px](../gold/code-policy-390.png)

- **Use one row per setting.** The label and a one-line
  explanation stand on the left, the value on the right at a fixed width
  as one connected choice.
- **The default is one connected row of choices with hints.** Exceptions
  per group are one quiet line with a link, not a second form.
- The side column shows recent changes. Separate ordinary sections with
  space. See [line weights](look.md#6-two-line-weights).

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
