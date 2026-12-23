### Typing a reply kept asking for the same message title

- **What happened:** Typing one reply in the Assistant panel requested a Mail message title 26 times. Opening the next message kept the original target.
- **Root cause:** The title lookup tracked the entire composer session. Each keystroke invalidated the session and started another request for the same reference.
- **Error class:** A network effect depends on unrelated edits to its owner.
- **Guard:** `AssistantPlace.browser.test.ts` counts title requests while typing and switching messages. It checks the submitted references after keeping a target, choosing a new one and withdrawing sharing on both phone and desktop.
