### Mockup checks must use the test runner's browser infrastructure

- **What happened:** The mockup screenshot checks failed in the WebKit CI job before inspecting a page.
- **Root cause:** The script always launched local Chromium, which the WebKit job does not install. Its file URLs also pointed at runner files unavailable inside the browser container. Once WebKit ran the checks, the starter's decorative status dot supplied its flex baseline and put text 1 px below its neighbor.
- **Error class:** A child browser tool bypasses the selected engine and assumes a shared filesystem.
- **Guard:** `mockup-shoot.browser.test.ts` forwards the selected browser and endpoint, serves its assets over HTTP, and runs every existing assertion in Chromium and containerized WebKit. It also checks unsupported browsers and aligned versus 1 px shifted text. The starter positions decorative dots outside flex layout so text supplies the baseline. The screenshot tool serves the mockup directory over HTTP and closes that server even when browser startup fails.
