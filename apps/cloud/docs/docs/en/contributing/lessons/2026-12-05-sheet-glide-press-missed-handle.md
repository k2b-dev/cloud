### A sheet test pressed beside the moving handle and passed without testing

- **What happened:** The WebKit test "a press that catches a glide and lifts off the handle without a click lets the
  glide land" failed once in CI (#5776): the sheet ended at half height, not full. On the test machine it passed 29
  of 30 runs.
- **Root cause:** The test read the handle's place before it started the glide and pressed there while the sheet
  rose. In 29 of 30 runs the press hit the list under the risen sheet, so the handle never saw it and the test
  passed without testing. In the one run where the press hit the handle, the handle let the glide go on after the
  capture was released, as it should, but WebKit then still sent the mouse's click to the handle, and a click on the
  handle switches the detent. The sheet itself did not lose the glide.
- **Error class:** A pointer test aims at an element that moves during the test and does not check that the press
  reached it, so the test passes without exercising the code it names.
- **Guard:** The test holds the glide at a fixed point before it reads the handle's place, asserts that the
  `pointerdown` target is the handle, takes away the one click WebKit sends after the capture is gone, and waits
  until the sheet has no running animation before it reads the result. It passed three runs in a row of the whole
  file in WebKit.
