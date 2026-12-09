### A head's folded deeds came after its close

- **What happened:** A record's head and a head `Bar` whose deeds did not fit put their own "…" after the close ×, so the head ended in "×, …" and the Tab key reached the close before the folded deeds. Apps whose own `Menu` stood before the × were right, so the order changed with how a head was built.
- **Root cause:** The fold drew its "…" after everything in the head's end, and the × an app passes is the last thing there. Nothing told the fold where the close stands.
- **Error class:** A shared part appended after content it does not own, where the content has an end of its own.
- **Guard:** A closing × (`Button closes` without words) sets the fold's own "…" right before itself, on the server and in the browser. `head-close-order.render.test.tsx` checks the server's order for a record's head, its line and a head bar, and that a head without a × or with a worded closing button keeps the "…" at the end. `head-close-order.browser.test.ts` checks at 1440 and 390 px that the "…" stands left of the × on its line and that the Tab key goes from the "…" to the ×.
