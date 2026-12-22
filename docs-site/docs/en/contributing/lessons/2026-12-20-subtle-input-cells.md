### A dense field rule started outside the component namespace

- **What happened:** The CSS scope check rejected the dense input rule on pages that mix UI versions.
- **Root cause:** A cell selector appeared directly under the page root, before the input that owned the styling.
- **Error class:** A rule for a shared control starts at an application element outside the component's namespace.
- **Guard:** `v2-css.test.ts` checks the stylesheet namespace. `input-subtle.browser.test.ts` also verifies the dense height and inset focus of a direct child in an application's table and the ordinary height inside a wrapper.
