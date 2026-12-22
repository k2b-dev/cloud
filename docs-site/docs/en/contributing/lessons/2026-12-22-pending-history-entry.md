### A departing notebook graph overwrote the next note

- **What happened:** Returning to a note while a graph search was pending could change the note's address and leave the graph on screen. The note could also inherit the graph's scroll position.
- **Root cause:** Back moved the history entry before the server responded. Timers in the old column wrote to that entry. Retrying a change to the selected node could even replace the note's path.
- **Error class:** A delayed write outlives the history entry that owns it.
- **Guard:** `nav-history.engine.test.ts` holds the response to Back and checks the address, state, and final column. `graph-controller.behavior.test.tsx` covers late search and scroll writes, a retry after Back to the same URL, and a valid retry after scrolling.
