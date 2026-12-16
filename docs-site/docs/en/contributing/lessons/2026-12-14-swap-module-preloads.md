### Page swaps requested modules even when every island was ready

- **What happened:** A swap scanned existing preload links and could fetch a module used only outside the incoming column.
- **Root cause:** Navigation processed the full document's preload list before checking which island entries the column still needed.
- **Error class:** Speculative downloads start before the consumer checks whether it needs any code.
- **Guard:** `packages/ssr/test/engine/nav-swap.engine.test.ts` checks that a swap with registered islands makes no request for an extra module. `packages/ssr/test/browser/nav-swap.browser.test.ts` checks that a missing entry still preloads its shared module once.
