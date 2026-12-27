---
"@k2b/ui": minor
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

A document that is made again while people look at it no longer sends them back to its first page. An application gives every version of a file the same `stateOf`, a new optional property of `LightboxItem`. The `Lightbox` and the small viewer then keep the shown version, with its page, place, scale and rotation, until the newer one is drawn. The Markdown to PDF tool uses it: people can read, zoom and keep the large preview open while they create the PDF again. If that fails, the preview shows the error with **Try again** in place of the old PDF. A new optional callback of the `Lightbox`, `onShown`, tells which item it shows now.
