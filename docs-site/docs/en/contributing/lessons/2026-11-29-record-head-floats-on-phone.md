### A record's own head kept the floating button's twin on the phone

- **What happened:** On the phone, a `Button floats` in the actions of a record's own head (`RecordHead` as a pane's head) stayed in the head beside the floating button, and the actions shortened the record's name to a few letters.
- **Root cause:** The rule that takes the floating button's twin out of a head on the phone named only a head bar's end (`[data-slot="head"] > .k2-bar > .k2-bar-end > [data-floats]`). The record's head keeps its actions in a part of its own, which that rule did not reach, and it kept them on the name's line at every width.
- **Error class:** A rule written for one container of a shared contract (the head's end) misses a new container that carries the same contract.
- **Guard:** The phone rule also names the record head's actions, which stand under the facts on the phone. `object-head.browser.test.ts` checks at 390 px that the actions stand under the facts, that the name keeps its whole line and that the floating button's twin is not shown.
