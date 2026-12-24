### A path cut the focus rings of its places

- **What happened:** In a `Path`, a focused place or its "…" showed only a part of its focus ring. The ring was cut above and below, and left of the first place.
- **Root cause:** `.k2-path` cut what does not fit with `overflow: hidden`. That box is as tall as its line, and a focus ring paints outside its element.
- **Error class:** A box that clips its content for the layout also clips what its children paint outside themselves, such as focus rings and shadows.
- **Guard:** The path cuts with `clip-path: inset(-3px)`, which leaves room for the 3 px ring and is no scroll box. `packages/ui/src/v2/path-focus-ring.browser.test.ts` walks every path of the demo with the keyboard at 390, 1024 and 1440 px in Chromium and WebKit, and fails when any box up to the page cuts a ring.
