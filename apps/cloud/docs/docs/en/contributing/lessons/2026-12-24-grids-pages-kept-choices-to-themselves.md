### Grids pages showed a part of the data without saying which part

- **What happened:** A table ignored the title chosen under Display. The phone's list showed the gross amount in one row and the net amount in the next, without a label. A calendar left out appointments because of a filter that it did not show. The base switcher offered only the open base on table, record, and configuration pages.
- **Root cause:** Each page decided on its own what to show. The value that explains the choice was read by another page, or it was an optional prop, and a page that left it out looked complete.
- **Error class:** A page narrows or picks what it shows, and nothing on it says so.
- **Guard:** `bases` is a required prop of `GridsV2Frame`, so the typecheck finds a page that does not read them. The views share one list of available kinds (`view-kind.ts`). Browser tests cover the chosen title, the phone's amounts, the calendar's filters and the counts: `table.browser.test.ts`, `record.browser.test.ts`, `views.browser.test.ts`, and `board.browser.test.ts`. `views-route.integration.test.ts` reads the switcher on every page of a base.
