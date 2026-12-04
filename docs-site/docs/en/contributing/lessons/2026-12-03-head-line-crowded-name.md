### A head's line crowded its deeds against a long name

- **What happened:** On a record whose name filled the line of a head that scrolls away (Core › Person), the line read as crowded. The note's sign stood right after the name, and with no fact beside the name the first deed began 4 px after it, closer than the 6 px between the deeds.
- **Root cause:** The facts' row starts 16 px into the gap before it (`margin-inline-start: -16px`), so that the first fact stands 4 px after the name. With the row empty, the deeds followed the name by 10 − 16 + 10 px. The line also repeated the problem's or note's sign, which the head already says.
- **Error class:** Spacing that holds only while a neighbour has content.
- **Guard:** The line draws no sign beside the name, and its deeds keep 12 px more before them (`.k2-ohead-line-end`), 16 px after a name that fills the line. `head-scrolls.browser.test.ts` fills the line with a long name and checks that the first deed stands at least 16 px after it and no closer than the deeds to each other, and that no symbol stands beside the name. It failed without the change.
