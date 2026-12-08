### A deadline in the month named an hour instead of its moment

- **What happened:** A timed deadline (an event whose end is its start) read "Send the press kit, 16:00 to 17:00" in the month of the `@k2b/ui` Calendar, while the day and the week say "Send the press kit, 16:00". Spaces' month showed it once Spaces started to show a timed task's time there.
- **Root cause:** The month's events come from `normalizeEvents`, which gives a zero-length entry an hour of room (`rangeEnd`) for its day and its layout. The month built each entry's label from that room, not from the event's own end.
- **Error class:** A layout value (room on a day) reused as a fact about the event (its end) in a label.
- **Guard:** A normalized entry marks itself as a `moment`, and the month's label reads it. `content-contract.render.test.tsx` renders a deadline with `start === end` in the month and expects its label to name 16:00 alone.
