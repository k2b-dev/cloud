### A stack's "+36" ran out of the room kept for it

- **What happened:** In the Spaces screens of #4197, `measureV2Layout` found the "+n" of a v2 `Avatar.Stack` standing up to 6 px outside its stack: "+36" in a table, "+9" beside one face in a narrow place, and every "+999".
- **Root cause:** The stack kept a fixed 30 px for its count, and the container queries that decide how many faces stand counted those 30 px into every threshold. A count of two or more digits in the meta font needs more than that, and a count beside one face is the widest a stack shows ("+1001" of 1002 people).
- **Error class:** A fixed reserve for text whose length comes from data: it fits the example it was drawn for and is cut by the first larger number.
- **Guard:** The stack now keeps the room of its widest count as padding at its end, in signs of the count's own font (`--k2-avs-rest` from the server, `1ch` per sign), and the queries measure only the faces, since a container query measures the content box. `avatar-counts.browser.test.ts` checks "+1", "+9", "+36", "+999" and a `total` in places of 240, 90 and 72 px at 1440 and 390, in Chromium and WebKit, with `measureV2Layout`.
