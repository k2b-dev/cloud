### Bound rows failed to render in a live chat

- **What happened:** A list, choice, or table could stop the chat from rendering with `blocks_data_only`.
- **Root cause:** Solid store proxies expose row values through getters. The path reader accepts only own data properties.
- **Error class:** A reactive wrapper changes the representation of validated data at a strict reader boundary.
- **Guard:** The live agenda test in `packages/cloud/src/ai/chat/live-turn.browser.test.ts` renders choices, a table, and linked and unlinked rows through the chat store and checks the link target from the edge of a row.
