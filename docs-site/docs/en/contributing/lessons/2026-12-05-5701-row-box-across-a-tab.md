### A row's box compared across a Tab counted the page's scroll

- **What happened:** The WebKit browser test of rows that open nothing failed now and then in CI (#5701): the first row of a list stood at y 1017 before a Tab and at y 393 after it, although the row had not moved in its list.
- **Root cause:** The test compared the row's box in the window before and after a Tab. A row that takes the focus when its neighbour goes does so without scrolling, so the page may stand anywhere; when the focused row stood below the window's edge, the Tab scrolled the page to the next stop (WebKit centres a stop out of view), and every box in the window moved with it.
- **Error class:** A test that asserts "nothing moved" with window coordinates across a step that may scroll.
- **Guard:** The test measures the row's place in its list, and it pins the page at its top before the Tab, the state CI met, so the step scrolls in every run. With the old measurement the test fails in Chromium and WebKit (1017 against 393 in WebKit, as in CI); with the new one it passes.
