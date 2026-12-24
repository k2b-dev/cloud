### A test looked for a state that only lasts while a request is open

- **What happened:** The Mail v2 browser test for "Fortschreiben" and "Erneut versuchen" timed out waiting for "wird geschrieben" in an unrelated merge group (#4703).
- **Root cause:** The test answered the summary request at once and then looked for "wird geschrieben". The page shows those words only while it asks. Right after the answer it reloads the workspace from the fixture server, which knows nothing of the mocked request and brings the summary back as it was, so the words stood for about 80 ms. A poll that came later, as on a loaded runner, never saw them.
- **Error class:** A browser test asserts a state that a later request of the page undoes, so it passes only when its poll falls into the window.
- **Guard:** The test holds the mocked answer until it has seen the state, then lets it through and checks the request (`mail-v2.browser.test.ts`, "the summary continues itself …"). Tests that look for an in-flight state hold the request that ends it.
