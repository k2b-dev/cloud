---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

The file viewer has one panel on the right for everything about a file. The small pages of a PDF moved there from the left, and the delimiter and encoding of a CSV file moved there from above the table. The panel also lists the sheets of a workbook with their number of rows, shows a CSV file as text, and says for every file its kind, size, and pages, pixels, or rows and columns. In Files it also says when and by whom a file was changed, and its folder. The "Details" button in the head and the key `i` open and close it. The choice holds for all files until the viewer closes. On a phone the same content comes from below. In `Lightbox`, an item takes `facts` for more lines of your own, and `initialPages` now sets whether the panel is open at first.

On a phone, a swipe down closes the sheets of `@k2b/ui/v2` again in current versions of Chrome.

A file whose name or folder has a "#" or a "?", such as "Offer #12.pdf", is now recognized by its ending everywhere `@k2b/ui` shows files.
