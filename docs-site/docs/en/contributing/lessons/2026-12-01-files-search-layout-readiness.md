### Wait for search rows before measuring their layout

- **What happened:** The Files search desktop browser test exceeded its 5-second deadline in WebKit (#5003), while the phone cases passed.
- **Root cause:** On the test VM, the first document-wide `settled()` wait spent 4.70 seconds waiting for its initial ResizeObserver delivery. Fonts were already loaded and no finite animations were running. The search rows were rendered; this extra observer event was unrelated to their readiness.
- **Error class:** A layout assertion waiting for an unrelated document lifecycle event.
- **Guard:** The local `searchRowsReady()` helper waits for visible result or loading rows and loaded fonts before measurements. These reduced-motion rows have static geometry, so reading their rectangles forces the layout the test needs without awaiting an unrelated observer or paint event. The existing browser test keeps every highlight, count, visibility and geometry assertion across results, loading and restored results at desktop and both phone locales. `settle-reads` guards the wait before geometry reads. Reduced motion remains explicit, and the 5-second deadline is unchanged.
