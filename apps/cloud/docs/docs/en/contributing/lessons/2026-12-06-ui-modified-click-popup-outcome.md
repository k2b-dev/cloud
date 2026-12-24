### Modified-click tests must observe navigation without waiting for page load

- **What happened:** A WebKit modified-click navigation test reached Bun's 5-second timeout without identifying the popup operation that stalled.
- **Root cause:** Suspected: a popup or document-load race. The original CI failure did not reproduce in 20 focused repetitions. The test combined two gestures in one budget, waited for a popup's full load, and left context events and popup waits at their 30-second defaults. A deliberately pending popup subresource confirms that waiting for full load can fail after navigation has already succeeded.
- **Error class:** Browser outcome assertions coupled to unrelated document loading.
- **Guard:** `packages/ui/src/v2/states-navigation.browser.test.ts` checks each real modified click separately, arms the page event before the click, and checks navigation commit while a popup subresource remains pending. Context waits inherit the existing 2-second limit. Separate Control and Meta guards observe default prevention after the link handler and verify that the in-place handler stays idle.
