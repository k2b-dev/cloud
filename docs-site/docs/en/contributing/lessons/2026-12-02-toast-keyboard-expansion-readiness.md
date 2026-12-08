### Wait until an expanded toast stack is tabbable

- **What happened:** The Toast keyboard browser test sometimes focused the newer error toast instead of the older success toast, although both were still open.
- **Root cause:** Alt+T focuses the rail and pauses timers immediately, but the scheduled layout frame removes `inert` from older slots. The test treated a 500 ms timer-hold check as proof that this frame had run. Holding that frame reproduces the skipped older toast while both cards stay open.
- **Error class:** A timer assertion used as readiness for a separate frame-driven interaction state.
- **Guard:** Before Tab, the keyboard case waits for the expanded rail and both nonclosing slots to be non-inert. It retains the timer-hold, close-button geometry, focus transfer and Escape assertions; elapsed time alone cannot satisfy keyboard readiness.
