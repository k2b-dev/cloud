### A renewed video counted as playing and stood still

- **What happened:** The address of a video in the Lightbox ran out, the video got a new one, and sometimes it did not play on. The WebKit test for this stopped the merge queue four times.
- **Root cause:** The Lightbox called `play()` during the seek to the point where the video goes on. WebKit on Linux then sometimes reports a video that plays, while its time stands still for good. The effect was known since the tests of `VideoPlayer` met it, but only their wait had been changed, and the Lightbox was not looked at. The Lightbox also dropped a refused `play()`, and the controls of WebKit then still offered Pause.
- **Error class:** A start counts as done because the browser accepted it, and nobody looks whether anything moves.
- **Guard:** `resumeVideo` in `packages/ui/src/internal/resume-video.ts` plays a renewed video on after the seek, starts one again that stands still, and pauses it if that does not help. The browser tests of the Lightbox and of `VideoPlayer` force a refused start, one aborted by the seek, and a stall. A wait that fails names the state and the events of the video.
