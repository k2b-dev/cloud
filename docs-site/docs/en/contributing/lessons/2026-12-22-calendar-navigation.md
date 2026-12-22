### Calendar shortcuts reloaded the page that a link opened in place

- **What happened:** Switching the Spaces calendar from week to day by pressing 1 reloaded the document and its workspace. Clicking Day kept the workspace.
- **Root cause:** The command followed the same URL with a direct location assignment, bypassing the host's installed page swap.
- **Error class:** Keyboard and pointer paths to the same destination use different navigation owners.
- **Guard:** `packages/spaces/src/frontend/calendar/cloud-calendar.browser-suite.ts` opens the day by shortcut and link with the command dispatcher and page swap installed. Both must swap the calendar without a document request.
