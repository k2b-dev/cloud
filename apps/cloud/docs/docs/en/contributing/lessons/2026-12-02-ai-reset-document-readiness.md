### Check a server-rendered filter reset after its replacement document arrives

- **What happened:** The AI usage browser test sometimes read a missing `view` after Reset in WebKit, although the final report retained the runs view.
- **Root cause:** FilterBar writes its filter state to history before UsageScreen replaces the document with the server-rendered report. The intermediate address has no `userId` or `view`, and the old main already has `data-ready`. Both former waits could finish before navigation.
- **Error class:** A same-document URL update and an old readiness marker mistaken for completion of a document navigation.
- **Guard:** The Reset case subscribes to `domcontentloaded` before the click, waits for the replacement main, then asserts the final address and removal of the person filter. The new-document boundary cannot be satisfied by the old ready main.
