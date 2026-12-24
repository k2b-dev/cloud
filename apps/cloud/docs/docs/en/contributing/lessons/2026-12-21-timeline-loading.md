### Loading a timeline moved its markers and text

- **What happened:** The marker grew from 17 to 32 px and the title shifted when a list loaded older events. The last loading row on the first page was one pixel too short.
- **Root cause:** The loading rows used the layout of a regular row with an avatar. The timeline uses a smaller marker, a different inset and a fixed height for every entry.
- **Error class:** A loading state uses different geometry from the content it replaces.
- **Guard:** `loading-lead.browser.test.ts` compares the markers, text lines and heights of the first and next page with rendered timeline entries on desktop and phone.
