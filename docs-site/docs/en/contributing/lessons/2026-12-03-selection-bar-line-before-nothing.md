### The selection bar drew a line before an empty room on the phone

- **What happened:** At 390 px with every row chosen, the selection bar showed "3 ausgewählt · Alle 24 wählen |", then an empty room, then "…" and the way out. Every action had gone into "…", but the line before the actions stayed.
- **Root cause:** On the phone the actions stand at the bar's end (`margin-left: auto`), so the bar's free room lands right after the line before them. The line stood whether an action was in sight or not.
- **Error class:** A divider that parts groups stays when the group on one side is empty.
- **Guard:** `selection-bar.browser.test.ts` checks at 390 and 1440 that every line in the bar stands at most 8 px from what it parts on both sides, and that the bar shows one line without an action in sight and two with one.
