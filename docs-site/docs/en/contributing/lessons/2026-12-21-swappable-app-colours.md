### Switching between Recent and Activity in Files reloaded the document

- **What happened:** Opening Activity from Recent replaced the whole document, including the panel and its unfinished work.
- **Root cause:** The two columns used different UI generations. Only the v2 document supplied the app colours that v2 overlays read from the body, so the shell signature had to reject the swap.
- **Error class:** A page option changes persistent shell state even though both pages can share that state.
- **Guard:** `Layout.render.test.tsx` checks that both pages supply the same colours and that an appearance change invalidates the shell. `page-swap.browser.test.ts` checks the document, scope, and theme colours across links, Back, and Forward on desktop and phone.
