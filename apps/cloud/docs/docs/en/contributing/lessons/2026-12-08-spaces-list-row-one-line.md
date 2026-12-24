### The Spaces list row height had no guard

- **What happened:** The Spaces list rows were two lines of about 52 px, while the approved mockup showed one line (#1516). The UI v2 port of the list (#4197) brought the mockup's row, one line of 44 px, but no test held that height. A later change could bring back the two-line row unnoticed.
- **Root cause:** The layout tests checked the v2 rules (no overlap, no cut text, no loading), not the numbers that the approved mockup sets for a row.
- **Error class:** A mockup number is ported but not pinned, so it can drift from the approved design while every layout rule stays green.
- **Guard:** `space-screen.browser.test.ts` measures every list row in the worst case:
  - at 1440 px, alone and beside an open item, each row is 44 px high and the title is one line with its note beside it;
  - on the phone, each row is at least 56 px, with the note under the title.
  With two-line rows, the wide tests fail.
