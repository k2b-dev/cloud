### A composed Code fixture must keep its canonical rights consistent

- **What happened:** The Grids Code fixture showed Mail rights after the Rights tab began using Core's per-right projection. Its refused Grids operation fell through to the generic recovery notice instead of opening the base's access dialog.
- **Root cause:** The fixture replaced the page's targets, operation labels and refused call, but retained the inherited version's Mail rights in `mayDo.rights`.
- **Error class:** A composed fixture updates an older presentation field while leaving the canonical read model inconsistent.
- **Guard:** `automations.render.test.tsx` checks the Grids rights, first-declaration label and absence of the generic fallback. `automations.browser.test.ts` exercises the access dialog through Save and checks accessibility at desktop and phone widths in Chromium and WebKit.
