### Click the visible slash option through its locator

- **What happened:** The German desktop slash-picker case failed with `/tabelle` still in the document after a raw-coordinate mouse press (#4991).
- **Root cause:** The test bypassed Playwright's actionability checks: it measured an autocomplete option, pressed at those coordinates, and immediately assumed completion had run. The failure confirms the press had not accepted completion; whether it missed a moving autocomplete target remains unconfirmed.
- **Error class:** A sampled pointer target and immediate state read mistaken for a completed interaction.
- **Guard:** The slash cases click the visible suggestion through its locator. All six slash/menu entry cases wait for the visible picker. The existing insertion, removed-trigger, focus, selection, and browser-error assertions remain. No sleeps, retries, or larger deadlines are added.
