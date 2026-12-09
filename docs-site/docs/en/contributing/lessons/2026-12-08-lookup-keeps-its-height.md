### A Lookup in a sheet jumped while the person typed and named a limit nobody reached

- **What happened:** In a phone dialog sheet, such as the Space picker of a new task, the sheet got lower and its buttons moved up when a search found fewer matches. The empty state stood 8 px taller than three matches. Every Lookup also said "Shows up to 8 matches. A more exact search shows others." under four matches.
- **Root cause:** The Lookup took the height of its current list, so the dialog around it followed every answer. Its empty and failed states kept 104 px, not the 96 px of three rows. It showed the hint without asking whether a search had reached the limit.
- **Error class:** A part whose content changes while the person works on it sizes the surface around it, so the surface moves under the pointer; and explanatory text shows in a state where it does not apply.
- **Guard:** `packages/ui/src/v2/lookup-dialog.browser.test.ts` checks the following in Chromium and WebKit at 390 and 1440:
  - the dialog keeps its place and height while a search narrows, finds nothing and widens again;
  - the hint is absent under the limit;
  - the hint shows at the limit and leaves with a narrower search.
