### A recovery action ignored the focus ring of its container

- **What happened:** A retry button in an error message always drew its focus ring outside the control. This could cut off the ring at a clipped edge.
- **Root cause:** The action set a fixed outline and offset. Containers can move the ring inside a control only when it reads the shared focus tokens.
- **Error class:** A local style overrides an accessibility setting that depends on the surrounding layout.
- **Guard:** `focus-contract.test.ts` checks the outline declarations. `focus-rings.browser.test.ts` tabs through a retry button and a link on desktop and phone.
