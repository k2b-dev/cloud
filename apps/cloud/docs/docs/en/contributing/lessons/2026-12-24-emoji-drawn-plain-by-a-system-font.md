### An emoji in running text was a plain glyph

- **What happened:** On a system whose text font holds plain glyphs of emoji, an emoji such as 😀 in a title or a message stood as an outline in the colour of the text.
- **Root cause:** The browser takes the first font of the stack that has the character. The stacks named the text font and then the system fonts, and a colour emoji font came last or not at all.
- **Error class:** A font stack that leaves a kind of sign to whatever the system finds first.
- **Guard:** `emoji-font.browser.test.ts` draws emoji in the four font stacks and fails when one has the colour of the text alone. It also checks that text symbols, digits and letters keep their glyph and their width. `message-row.browser.test.ts` checks that the emoji face arriving late moves no row.
