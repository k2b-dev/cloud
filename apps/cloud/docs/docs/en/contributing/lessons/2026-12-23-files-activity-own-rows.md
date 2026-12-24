### Activity called an administrator's own files unavailable

- **What happened:** An administrator uploaded files and opened Activity. Every row said "no longer available" although the files were there. Uploads that broke off and were done again stood beside the finished one as "Running".
- **Root cause:** The reader never looks into the storage for administrators. The row cannot tell "not looked for" from "gone", so it claimed the second.
- **Error class:** An unknown shown as a negative result.
- **Guard:** A reader test asks as an administrator for a row in a storage of their own and expects the live item. A row whose storage was not looked into gives no hint. A unit test expects a repeated upload to show only as the finished one.
