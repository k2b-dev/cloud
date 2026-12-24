### The mockup showed a solid blue button at rest

- **What happened:** An approved mockup could show a solid blue action where the shipped button had a light tint.
- **Root cause:** The standalone template defined its own button colours. The layout tests checked the space around each button but never compared its colours with the shared control.
- **Error class:** A design example drifts from the component it represents.
- **Guard:** `mockup-shoot.browser.test.ts` compares text, fill and border colours at rest and on hover in both themes. It covers the record header, the floating phone action and the retry button.
