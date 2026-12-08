### A slow gesture must carry a bounded velocity

- **What happened:** The BottomSheet scroll-to-drag test sometimes dismissed the sheet instead of landing at half height.
- **Root cause:** Six touch moves sent back to back described a flick whenever the browser delivered them in a burst. The test called this input a slow pull without defining its speed.
- **Error class:** Gesture tests with scheduler-dependent input velocity.
- **Guard:** The motion test's slowSwipe helper spaces each move by at least 150 ms. Its largest step is 50 px, below the production 0.4 px/ms detent threshold. The test checks that no dismissal occurred and that the sheet landed at half height.
