### A new search after an empty one spoke before its answer

- **What happened:** In Administration, clearing a group or people search without matches left a blank list until the answer arrived. A group's member search said that nobody was in the group.
- **Root cause:** The screens chose and worded the empty state from the requested search, while the pages on screen still belonged to the previous one.
- **Error class:** A view describes a pending request as if it were the result on screen.
- **Guard:** `Groups.shell.browser.test.ts` and `People.shell.browser.test.ts` hold the answer and check that the previous empty state, its words and the address stay until it arrives.
