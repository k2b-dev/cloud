### A page swap removed its progress bar while it was still growing

- **What happened:** Switching between Code runs could leave the impression that only part of the page had loaded.
- **Root cause:** The bar existed only while the swap was pending. Clearing that flag removed the bar immediately.
- **Error class:** A visible transition loses its final state when its source finishes.
- **Guard:** `page-swap.browser.test.ts` checks a fast swap, the visible bar reaching full width before it fades, and the static reduced-motion state.
