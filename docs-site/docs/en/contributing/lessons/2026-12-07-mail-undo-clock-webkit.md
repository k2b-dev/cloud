### A startup reload raced the Mail Undo clock tests

- **What happened:** Mail draft panel countdown tests intermittently timed out in WebKit at the default five seconds, on different countdown and Undo assertions.
- **Root cause:** The panel runtime synchronizes a missing timezone cookie by reloading the document. The fixture started each clock test with that cookie missing. The first panel could appear before the reload, so a clock step or assertion could race a replacement document and its new countdown timer.
- **Error class:** Browser clock tests advancing time before the final document is ready.
- **Guard:** `MailDraftPanel.browser.test.ts` pins the browser timezone to UTC, seeds its matching cookie before navigation, installs and pauses the clock before mounting, and waits for the completed mount. It asserts the exact main-frame navigation sequence, allowing a reload only after successful Undo. The pending Undo case also waits until the server receives cancellation before advancing time. Clock tests retain the default five-second budget.
