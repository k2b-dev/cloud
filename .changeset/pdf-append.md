---
"@k2b/stdlib": minor
---

`@k2b/stdlib/pdf` can now join PDF files. `pdf.append(files)` makes one file with all pages of all files, in the order of the list. Attached files, bookmarks, named places, page labels and layers of all files stay, also if two files use the same name for different things, and every link that stays leads to its own page or file.

What a document has only once, such as its title, its language and its settings, comes from the first file. Notices name what a later file loses, and `document` says which file it is. With two or more files, the structure for screen readers (tags) of all files is always lost, and a notice says so. Only the first file may have form fields. Another file with fields is refused with `FORM_NOT_FIRST` or `SEVERAL_FORMS`. The limits `maxBytes` and `maxPages` count for all files together.
