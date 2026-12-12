### protect pending creation and keep empty pages navigable

- **What happened:** Keep table creation open until the write settles and confirm discarding a changed import name. Show export progress once and the file size once known. Give empty trash pages a scoped explanation and a way back to the first page.
- **Root cause:** The create dialog stayed dismissible during its request, import names persisted only on open, and pagination and empty copy assumed that a page represented its entire collection.
- **Error class:** Pending work and page state lost on dismissal or empty results
- **Guard:** Browser tests hold the table write, cancel dismissal of an edited import, count export status messages and open empty later pages in both trash and expired drafts.
