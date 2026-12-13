### A compact approval grew after an answer on a phone

- **What happened:** An older chat approval grew by 21 pixels when the person answered it.
- **Root cause:** A keyed Solid `Show` switched from `undefined` to `false`. Both values selected the compact row. Mounting it again reserved extra space for loading.
- **Error class:** A change in component identity discards layout state during a transition.
- **Guard:** The compact approval test in `packages/cloud/src/ai/chat/live-turn.browser.test.ts` compares the row's position and height before and after the answer on desktop and phone in both themes.
