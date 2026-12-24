### A late file read reopened the Code tab

- **What happened:** Selecting a file and moving to Runs before the file arrived put the old file back in the address.
- **Root cause:** A counter tracked requests within a single file viewer. It could not see a navigation started by another control.
- **Error class:** A stale asynchronous response commits history.
- **Guard:** `CodeSourceTab.behavior.test.tsx` and `CodeProject.behavior.test.tsx` hold a file response until Runs has taken over. They check the address and the visible file. The project test also checks that the loading indicator clears and that no further chunk is requested.
