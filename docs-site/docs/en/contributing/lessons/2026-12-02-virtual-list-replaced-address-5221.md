### A virtual list stored its position under an address the app had replaced (#5221)

- **What happened:** In the Links graph a reader sorted the list, scrolled and reloaded, and the list started at the top. The position had overwritten the one of the unsorted list.
- **Root cause:** `useVirtualRows` built its storage key once, when it connected, from the address of that moment. The graph writes its sort and filters into the address with `replaceState`, so every later position was stored under the first view.
- **Error class:** A key is derived once from state that changes in place.
- **Guard:** A position is stored under the address it was read under. `virtual-list.browser.test.ts` covers a replaced address, a reload without a scroll, the first view and a router that leaves; `notebook-graph.browser.test.ts` covers sort, filter, reload and Back.
