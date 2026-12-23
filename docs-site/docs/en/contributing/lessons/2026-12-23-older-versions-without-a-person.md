### Older versions of a file did not say who made them

- **What happened:** The history of a file named the person of the current version only. An older version showed its number, size, and the time it was replaced, and the upload that had made it stood as a separate line without a version.
- **Root cause:** The list joined the current version with the change that wrote it, and left the kept versions out. In object storage a kept version has the ID of the revision it was written with, and the change records the same revision, so the server knew the answer all along.
- **Error class:** Two records of one event are joined for the first item of a list and not for the rest.
- **Guard:** Each version now takes over the change that wrote it, on an exact match of the revision. A browser test in `FolderView.browser.test.ts` opens every version and expects its person, deed, and time, and no second line for the change. Filegate gives a version an ID of its own, so the person stays unnamed there instead of being guessed.
