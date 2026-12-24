### A layout check and a later measurement saw two different layouts

- **What happened:** The Mail v2 browser test "a reader reads a draft beside the Drafts list" failed in a merge group with `Expected >= 65, Received 0`. The draft's text measured a width of 0 right after a wait had seen a width above 0 (#4982).
- **Root cause:** The test waited for the body's width in one browser call and measured it in a second call. Between the two, the reader pane could draw again, so the measurement read a body that was not laid out yet.
- **Error class:** A wait for a layout condition and a measurement that depends on it run as two separate reads, with a render possible in between.
- **Guard:** The test waits for the page to settle and then measures in one `waitForFunction`. That call returns the measure only from a laid-out body with its paragraphs, so the check and the measurement read the same layout. The file ran 5 times in a row in Chromium without a failure.
