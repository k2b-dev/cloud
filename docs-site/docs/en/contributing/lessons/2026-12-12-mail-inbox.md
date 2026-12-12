### Preserve the search and selection behind a mailbox list

- **What happened:** Editing a search lost its scope and return path. A list with repeated conversations could report the wrong selection. Navigation omitted send problems and list preferences, and the kept list lost its page.
- **Root cause:** The head rebuilt searches from text alone, compared conversation counts with row counts and derived navigation from a different set of records than the visible list.
- **Error class:** Inconsistent state across list representations.
- **Guard:** Mailbox browser tests cover scoped search, returning to a folder, the list menu, row names and delivery problems. Selection and navigation tests cover duplicates, limits, hidden mailboxes and kept list links.
