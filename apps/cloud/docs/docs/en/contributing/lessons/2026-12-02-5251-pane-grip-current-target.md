### A pane grip kept the reset of its previous column

- **What happened:** Inserting a pane retargeted the seam but reset the old pane. A narrow server pane announced its default width until interaction.
- **Root cause:** The grip captured its initial rest option, and lazy behavior binding left responsive width metadata stale.
- **Error class:** Reactive options captured once; accessibility metadata lagging responsive layout.
- **Guard:** `pane-narrow.browser.test.ts` inserts a pane and checks the untouched server grip. `v2-css.test.ts` guards the phone query and defined custom properties.
