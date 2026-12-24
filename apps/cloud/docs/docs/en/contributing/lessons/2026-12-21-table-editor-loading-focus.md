### A failed table editor download left keyboard users on the cell

- **What happened:** The editor offered a retry. Enter kept activating the cell and Tab moved to the next field, which dismissed the message.
- **Root cause:** The loading panel left focus on the original control even after the panel gained a retry button. Tests that bundled the editor into the page could never see a failed download.
- **Error class:** A recovery action appears outside the keyboard path that led to the failure.
- **Guard:** `editable-table.browser.test.ts` holds the editor module request in a hydrated table. It fails the request and checks retry, dismissal, and focus return at phone and desktop widths. It also checks that a successful download after Escape leaves the editor closed.
