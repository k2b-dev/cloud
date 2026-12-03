### Four v2 slots were made twice and broke hydration

- **What happened:** `Board.foot`, `ColorInput.preview`, `ErrorScreen.foot` and `Dialog.status` in `@k2b/ui/v2` made a component passed as the slot twice. On the server the first copy was thrown away, so a hydrating browser looked for nodes the server never sent and the island did not come alive. An open dialog made its status more than once.
- **Root cause:** Each part checked the slot with `<Show when={props.x}>` and then read `props.x` again for its content. A JSX prop is a getter, so each read made the slot anew.
- **Error class:** Repeated JSX slot construction.
- **Guard:** The four parts read their slot once through `resolveChildren`. `packages/ui/src/v2/slot-once.browser.test.ts` passes a real component into each slot, counts how often it is made on the server and after hydration, checks that it stands once and that hydration has no errors, and opens a dialog with a status. It failed on the previous code in all eight cases and passes in Chromium and WebKit. A text rule for `<Show when={props.x}>{props.x}` was tried and left out: most of its matches in the repository are strings and numbers, which are safe.
