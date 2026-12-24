### A failed copy could show a success message

- **What happened:** Copying a web link in Gustav could report success even when the clipboard refused the write. A message on a page using both UI versions could also cover another action.
- **Root cause:** The web tab swallowed the rejection before showing success. The two notification regions placed themselves independently.
- **Error class:** A notification loses the result of its operation or the space occupied by another notification.
- **Guard:** `button-loading.browser.test.ts` and `message-row.browser.test.ts` cover rejection after success. `toast-stack.browser.test.ts` checks that both stacks stay reachable and the workspace returns to its normal position after dismissal.
