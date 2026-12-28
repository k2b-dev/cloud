---
"@k2b/stdlib": minor
---

`@k2b/stdlib/pdf` can now take pages out of a PDF file and split it. `pdf.extractPages(file, pages)` makes a file with only these pages, and `pdf.split(file, parts)` makes one file for each list of pages. What belongs only to the other pages, such as pictures, fields and attached files, is not in the result, and notices list what the remaining pages lost. The structure for screen readers (tags) is lost when pages are left out, and a notice says so. The original file keeps it.

`reorderPages` and `rotatePages` now also say when a page has a list of pictures and fonts, and the level above it has more of them: viewers such as pdf.js showed these before. A value of the wrong kind, for example a text in the place of a number, is now kept, named in a notice, or the file is refused. The notice `attachments_removed` also has the `count` of the files. If the list of buttons of a field has empty places, the texts for the buttons (`Opt`) lose the same places, so each button keeps its text. If a button has no text there and viewers would show another value for it, a notice says so.
