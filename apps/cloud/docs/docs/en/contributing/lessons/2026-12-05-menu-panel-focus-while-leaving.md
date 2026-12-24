### A phone panel lost its entry's focus while it slid out

- **What happened:** The WebKit test "on the phone Escape closes the panel's sheet first and leaves the menu open,
  wherever the focus stood" failed in CI on a pull request that changed no UI code. The panel closed and the menu
  stayed open, but the focus stood on the menu container, not on the panel's entry. Ten ordinary runs of the file on
  the test machine passed. With a page kept busy (a task of 30 ms every 35 ms), five of eight runs ended on the menu
  container.
- **Root cause:** Escape gave the focus back to the entry at once. The closing sheet's viewport then still covered
  the screen. WebKit keeps the mouse where the finger tapped and moves it on a timer after the layout changed. On a
  busy page, that move came after the first frame. The mouse left the menu for the leaving viewport, and core's
  `pointerleave` (pointer type mouse) cleared the menu's highlight and focused the menu container. The panel's
  fallback from #5294 checked the focus in exactly one frame, before that move, so nothing put the focus back.
- **Error class:** A focus repair that runs once, at a fixed moment, loses against a fallback focus that arrives
  later while the closing layer is still in the page.
- **Guard:** The panel puts the focus back from the page body or the menu container each frame while the panel slides
  out, and once after. A focus that went to another entry or control stays where it is. The new browser test
  "on the phone the entry keeps the focus while its panel slides out, also when the mouse leaves the menu" makes the
  exit last with a style and sends that `pointerleave` two frames after Escape. It fails in Chromium and in WebKit
  against the earlier `menu-panel.tsx` (three of three runs each), and passes with the fix.
