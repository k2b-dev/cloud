### Removing a row during a save allowed a second write with the old revision

- **What happened:** A local filter hid the edited row during a save. Clearing the filter let the user submit another change before the app knew the outcome of the first write.
- **Root cause:** The editor ignored late replies after cancellation but only marked the row as stale when it received a conflict or a rejected promise.
- **Error class:** A client treats cancellation as proof that the server discarded a write.
- **Guard:** `table-draft.behavior.test.tsx` checks loss of the row, column or write permission during a save. `editable-table.browser.test.ts` restores the same row through a filter and verifies that the editor waits for a new read before it accepts another change.
