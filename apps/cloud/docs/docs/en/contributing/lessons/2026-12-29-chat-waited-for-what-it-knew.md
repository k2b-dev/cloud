### Chat waited for the server to show what it already knew

- **What happened:** A click on a chat showed nothing for a quarter of a second, also on the way back to a chat that had just been open. On a slow computer it took close to a second (#7286).
- **Root cause:** The page forgot a chat when the reader left it, so every way back started empty and waited for the answer. The answer then arrived in several changes of state. Each one gave the list of chats a new array with the same rows, and the list measured itself again. On the phone app and in the side panel, the request also waited for a view transition, which held the old picture until the server had answered.
- **Error class:** State that did not change looks new to the parts that show it, and work that nobody sees comes before the picture that the person asked for.
- **Guard:** `chat-switch.browser.test.ts` in `apps/cloud/services/chat/src/frontend` checks what stands in the first frame after a click while the server's answer is held back. It also counts how often Chromium computes styles for one change of chat. That is work and not time, so the limit is the same on a slow machine.
