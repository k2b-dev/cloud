### Inventory scans must retain the backend they inspected

- **What happened:** S3 orphans disappeared or appeared as conflicts. Opening a same-named Filegate row could show actions for S3 instead. A partial scan could hide matches and its continuation. Concurrent adoption could mark a Filegate binding as provisioning for S3.
- **Root cause:** The inventory scanned one root and the detail view selected by name. Both lost the backend. The view also treated an empty page as the end of the scan. Creation accepted a competing claim by identity and path alone.
- **Error class:** Backend identity lost between discovery, reservation, and execution.
- **Guard:** `s3-provisioning.integration.test.ts` covers both roots, orphan actions, scan cursors, and competing claims. `files-admin.behavior.test.tsx` checks empty and partial pages. `FilesAdmin.interaction.browser.test.ts` opens both same-named rows by keyboard and checks which actions each offers.
