### A failed confirmation read keeps its result and recovery strip mounted

- **What happened:** A failed read beside retained keys or domains rendered a full Failed state. Retrying removed the error and replaced useful rows, shifting the page. An absent approval-device seed also began fetching after an infinite-query contract change.
- **Root cause:** Rendering followed the current query error alone, which clears at retry start, and an empty initial page array was used as a loading gate.
- **Error class:** Async recovery loses the last usable result or silently starts an unread request.
- **Guard:** Core browser tests hold a retry response and assert row and Notice DOM identity and strip height until recovery. Approval tests preserve failed and unread SSR states with no hydration request; enabled gates absent infinite-query seeds. Skill-reset tests wait for the response before inspecting the fixture’s recorded JSON body.
