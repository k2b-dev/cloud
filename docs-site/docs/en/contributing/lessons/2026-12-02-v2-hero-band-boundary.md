### Hero padding changed ordinary message bands

- **What happened:** Sharing hero padding through every `Band` made the approved Mail message 4 px taller.
- **Root cause:** A generic content container was treated as a hero even when it held a message or form.
- **Error class:** A role-specific visual change escaped into unrelated content.
- **Guard:** `Band hero` explicitly opts into the shared hero tokens. `head-sizes.browser.test.ts` checks both hero and ordinary padding; the Fibel screen regression retains the approved 285 px Mail message. The context-head exception cites #5059 item 10, which requires 13/600 in a 52 px row in every column.
