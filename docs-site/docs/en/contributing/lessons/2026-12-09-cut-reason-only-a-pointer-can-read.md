### A cut reason that only a pointer can read

- **What happened:** After #6199, `UnsavedBar` cut a failure's reason to the count's room. At 390 px it showed only
  "Nicht g…". The whole words stood in a `title`, which a touch screen never shows. A person on a phone could not learn
  why the save failed.
- **Root cause:** A `title` attribute was the only way to read the cut words. It needs a resting pointer.
- **Error class:** A text alternative that one input mode cannot reach (hover only).
- **Guard:** The cut reason is a plain button that opens the whole words in a `Popover` panel, a sheet on the phone,
  for a press, a tap and the keyboard. It has no `title`. `packages/ui/src/v2/unsaved-bar.browser.test.ts` taps the
  reason at 390 px and presses it at 1440 px, in Chromium and WebKit. It checks the whole words in the panel, that
  neither button moves, and that Escape gives the focus back. The panel's words are a `Text`, so they stand on the
  panel's 16 px text edge. Every popover's sheet on the phone carries a dialog's grip and 24 px above and below its
  content, so a sheet of one line covers the floating bar under it whole. The test checks the edge, the 24 px and the
  covered bar.
