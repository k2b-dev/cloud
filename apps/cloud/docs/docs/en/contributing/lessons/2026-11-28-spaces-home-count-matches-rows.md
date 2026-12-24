### A Spaces home tab counted other rows than its list showed

- **What happened:** On the Spaces home, For me counted assigned events while its list showed only tasks, Upcoming listed and counted overdue tasks, and Today counted every entry of the day but listed only the first five.
- **Root cause:** Each count and its list wrote their own SQL condition in `dashboardSnapshot` and `listMyTasks`, and the lists had fixed limits without a next page, so the conditions drifted apart and the counts ran past the rows.
- **Error class:** A count and the list it labels are two reads with separately written conditions or a hidden limit.
- **Guard:** The count and the list read one shared SQL condition per view (`assignedOpenTaskMatch`, `upcomingMatch`), and `every view counts exactly the rows it pages through` in `packages/spaces/src/service/overview.integration.test.ts` loads every page of each view and compares the rows with the tab's count.
