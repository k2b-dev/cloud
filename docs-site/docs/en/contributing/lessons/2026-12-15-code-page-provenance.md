### The page badge and the information card repeated the same brand

- **What happened:** The card repeated the feat/code mark, and the warning about sending data appeared under the heading for checks that had passed.
- **Root cause:** A single paragraph combined the permission to run scripts with what those scripts could do.
- **Error class:** A positive status obscures a separate risk.
- **Guard:** `page-host.render.test.ts` checks for one wordmark in the trigger and a separate disclosure only for scripted pages. `page-frames.browser.test.ts` checks the badge position and the visitor warning.
