### Keep the field name stable across input modes

- **What happened:** The password prompts in Files and Mail no longer matched their exact labels.
- **Root cause:** A touch hint added the word “Required” to every required label. Hiding the word visually left it in the label text.
- **Error class:** A visual cue changes the name used to find a control.
- **Guard:** `head-media.test.ts` checks the label text and the native required attribute on the server. `signature.browser.test.ts` checks the visible touch hints and the same exact label in the browser.
