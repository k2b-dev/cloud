### Wait for the new document after saving settings

- **What happened:** The Files administration settings browser test sometimes stalled in WebKit on its second save, waiting for the first save’s navigation to finish.
- **Root cause:** Saving calls `refreshCurrentPath()`, a full document navigation to the same URL. The test only waited for the save bar to detach. The departing form clears that bar before the reload commits, so the next edit could run in the departing document.
- **Error class:** A local UI update mistaken for completion of a document navigation.
- **Guard:** The interaction test’s `saveSettings()` helper subscribes to the next `DOMContentLoaded` before clicking Save, then waits for the arriving form and checks that its token and save bar are clear before another edit. Both saves use this boundary; no deadline or retry changed.
