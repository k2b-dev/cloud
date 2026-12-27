---
"@k2b/stdlib": patch
"@k2b/cloud-product": patch
---

Until now, `reorderPages` and `rotatePages` of `@k2b/stdlib/pdf` could lose things without a notice, although each result promises to list what it could not keep. One page label with a wrong start number, or at a position between two pages, removed the page labels of the whole file. Now the other labels stay, and a value that no label can have is left out and reported.

A field that a form lists below another field which does not know it disappeared. Such a file is now refused with `UNSUPPORTED`.

Pages with layers now also stay visible when the file has no list of these layers, or a list with empty places.
