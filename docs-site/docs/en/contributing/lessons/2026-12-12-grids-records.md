### keep unfinished line items and attachments through record edits

- **What happened:** Removing one line could revert another amount. A save could omit a pending attachment, and invalid cells and choice fields could be unreachable on phones. The editor now keeps those inputs, also restoring a reference link by ID on discard.
- **Root cause:** Temporary values used row offsets, focus could land in a hidden grid, and file uploads lived outside the save cycle.
- **Error class:** Draft state diverges from the values a form commits.
- **Guard:** Record browser tests remove an earlier row, correct the surviving cell on a phone, choose a declared value, discard a reference and delay or retry an upload.
