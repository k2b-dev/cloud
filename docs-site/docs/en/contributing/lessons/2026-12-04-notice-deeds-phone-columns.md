### A notice's second deed stood half a phone away from its first

- **What happened:** On a phone, a v2 `Notice` with two short `deeds` put the second deed in the middle of the band, far from the first. The Notebooks notice for a device that could not save showed "Retry saving" at the edge and "Edit in this tab only" with a wide gap after it.
- **Root cause:** The phone rule laid the deeds out in two columns of equal width (`1fr`), so the second column always started at half the band, however short the first deed was.
- **Error class:** A layout split into equal shares where the parts should stand as wide as their content, one gap apart.
- **Guard:** Test: `notice-deeds.browser.test.ts` expects the second deed on a phone one gap (16 px) after the wider deed of the first column.
