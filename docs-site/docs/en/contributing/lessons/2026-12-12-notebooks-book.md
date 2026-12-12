### Back skipped the last subpage of a chapter

- **What happened:** Moving to the next chapter and then going back skipped the last page read.
- **Root cause:** Next followed depth-first order while Back stopped at the previous sibling.
- **Error class:** Opposite directions in a paged hierarchy can disagree when the neighboring branch is incomplete.
- **Guard:** `book-pager.test.ts` covers nested and partial levels. `BookNavigator.behavior.test.tsx` verifies that Back finds a missing subpage without opening the branch.
