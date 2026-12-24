### Keep a local recording after a failed upload

- **What happened:** Closing Gustav's panel after an upload failed could lose the recording. The error notification covered the retry menu on narrow screens.
- **Root cause:** The panel checked for a busy recorder. A failed transfer left the recording in memory while the recorder was idle. A separate browser unload listener missed panel changes.
- **Error class:** A navigation guard confuses an idle transfer with saved input.
- **Guard:** A browser test records a tone, fails the upload twice, checks the panel and reload guards, and uses the retry menu to discard the recording.
