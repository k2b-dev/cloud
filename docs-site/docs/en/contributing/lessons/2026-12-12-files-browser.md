### Keep focus and selection separate in file collections

- **What happened:** Keyboard users could not reach navigation tiles, touch users could lose their selection, and a failed branch looked empty.
- **Root cause:** The grid used only selectable IDs, the hidden details action stayed active and the branch renderer ignored failures. Search kept stale choices during refresh.
- **Error class:** Conflated collection states.
- **Guard:** Browser selection and organization tests cover navigation, touch targets, branch retries and filtered folders. Template and destination tests hold or fail the next page.
