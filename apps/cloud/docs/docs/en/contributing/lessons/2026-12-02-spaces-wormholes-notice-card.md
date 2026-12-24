### A notice band stood inside its column while its neighbours stood on the column's inset

- **What happened:** the Wormholes note drew its tint across the settings column and its sign 20 px inside it. Beside the facts and the empty state, which then started on that 20 px inset (now they start on the column's edge), the tint did not line up with anything.
- **Root cause:** a band notice is made for an edge-to-edge surface. A padded column needs the card form.
- **Error class:** a surface form used in a place with a different edge.
- **Guard:** the note uses `Notice inset`; the strip of a failed read stays a band across the section, as `read-recovery.browser.test.ts` requires. `settings.browser.test.ts` checks that the card starts where the empty state below it starts and that its sign stands inside it, on the desktop and the phone.
