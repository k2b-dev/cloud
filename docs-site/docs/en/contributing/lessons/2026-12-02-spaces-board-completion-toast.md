### Completion feedback must share Undo's dismissal

- **What happened:** Checkbox Undo could leave a completion toast offering a stale Undo. The board's completion shortcut also still opened the legacy toast rail instead of the page's v2 toaster.
- **Root cause:** The shared completion helper needed to retain the v2 toast's ID and dismiss it when either Undo path ran. The calendar added that support; the board still omitted its existing `useToast()` function when calling the helper.
- **Error class:** A second undo path leaves the first path's UI live.
- **Guard:** The calendar tray browser suite tests both checkbox and toast Undo through the shared helper. The Kanban browser test `the completion shortcut offers one v2 Undo, which restores the card once and dismisses its toast` guards the board's use of that helper and verifies one restore request with no remaining or duplicate toast. Board cards currently have no completion checkbox.
