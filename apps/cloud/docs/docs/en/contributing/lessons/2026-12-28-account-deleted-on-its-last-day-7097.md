### An account was deleted on the day shown as its last

- **What happened:** The page said that an account ends on 27 December. The account ended early that morning, and the cleanup deleted it while the page still showed that day as the last one. An account whose day an administrator had typed lasted until the evening.
- **Root cause:** Several places worked out the end of an account by adding days to the current time, and most of them kept the time of day. Only the typed day and one FreeIPA path moved it to 23:59:59 UTC. The cleanup compared the instant, while every page shows only the day.
- **Error class:** A day shown to people is stored as an instant, and each writer picks its own time of day.
- **Guard:** `endOfAccountDay` in `accounts/model.ts` decides the end for every writer, and the cleanup asks `startOfAccountDay` whether the last day is over. `last-day.integration.test.ts` creates, extends, changes and repairs accounts at six frozen moments and compares each end with the same day entered by hand. It also runs every cleanup on the last day and on the day after.
