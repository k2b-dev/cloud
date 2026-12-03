### A restoreKey read again with the same value replayed the stored place

- **What happened:** After #5404, a `VirtualList` whose `restoreKey` is derived from its data (Core's `list.pages()[0]?.source`, Chat's list model made anew on each live change) treated every change of that data as a new key. It stored its last look, cleared it and replayed the stored place: a list scrolled on after a stored look jumped back to it on the next change of its rows.
- **Root cause:** The list watched the key with Solid's `on(() => options.restoreKey?.())`. `on` runs on every notification of what it reads, not only on a new value, and a key computed in JSX is read again whenever anything it reads changes.
- **Error class:** A reaction to "a value changed" subscribes to the expression that computes the value instead of to its result.
- **Guard:** The list reads the key through a memo (`createMemo`, which compares values) and reacts to that. `virtual-list.browser.test.ts` covers a key read from the rows that keeps its value while the rows change after a stored look: the list stays where it is, in Chromium and WebKit.
