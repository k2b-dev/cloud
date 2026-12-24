### A test read the access calls before the summary had read the list again

- **What happened:** The Grids certification of #5528 went red in `bases.browser.test.ts` ("Zugriff counts the grants in its tab"). The test expected a `PATCH` and a `GET` of the base's access list and saw only the `PATCH`.
- **Root cause:** After the access dialog saves and closes, the summary reads the list again (`GET /access`) on its own time. The test checked the recorded calls as soon as the dialog had left the page. On a busy runner, that came before the `GET`.
- **Error class:** A test that asserts a follow-up request at the moment an unrelated sign (a dialog closing) appears, instead of waiting for the request itself.
- **Guard:** The test now waits for the answer to the `GET` (`waitForResponse`, set up before the save) and then checks both calls. The route records a call before it answers, so the answer means the call is recorded. The file ran 20 times green in Chromium and once in WebKit.
