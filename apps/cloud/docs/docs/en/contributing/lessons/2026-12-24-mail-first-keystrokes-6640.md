### The first keys in a new message were lost

- **What happened:** Whoever opened a message, a reply or a draft in Mail and typed at once could lose the first characters. Tests that hold the draft's lock or live document back lost text in both edit modes, in Chromium and WebKit.
- **Root cause:** The editor stood there with a caret but refused input until the server had answered. The shared mode also replaced the text on the screen with the server's version when it arrived, and set the typed text a moment later without its caret. When the first try to open a shared draft failed, the retry did not open it again.
- **Error class:** A field shows a caret before it takes input, or a late server answer replaces what was typed since the request.
- **Guard:** `mail-first-keystrokes.browser.test.ts` holds each opening answer back, types through it in both modes and engines, and compares every character in the editor and on the server. It also checks each frame for layout changes. `mail-draft-session.behavior.test.tsx` covers closing and failing while a draft opens. No repository rule: a rule cannot tell a field that waits on purpose from one that loses keys.
