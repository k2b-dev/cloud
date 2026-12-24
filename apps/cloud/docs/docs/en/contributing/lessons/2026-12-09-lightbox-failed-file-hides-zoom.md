### A file that failed to load still offered zoom

- **What happened:** In the v2 `Lightbox`, a PDF or a picture that could not load showed its notice with Try again and Download, and below it the zoom pill with "− 100 % +". The buttons were live, so + zoomed a file that was not there, and the zoom stayed when Try again drew the file.
- **Root cause:** The frame chose the pill from the kind of file alone (`zoomable(kind())`). The state of the stage, loading, drawn or failed, stayed inside `LightboxStage`, so the frame could not know that nothing was drawn.
- **Error class:** A control in a surrounding frame that depends on the shown content, but reads only the content's type and not its state.
- **Guard:** The stage reports a failure to the frame (`onFailed`), and zoom, its keys and the page counter follow `zooms()` and `paged()`, which are false for a failed file. The pill stays in its place with `visibility: hidden`, so the strip below it does not move. `lightbox.browser.test.ts` checks in Chromium and WebKit, at 1440 and 390 px, that a PDF that cannot load hides the pill, that + does nothing, and that after Try again the pill shows 100 % with the strip at the same place.
