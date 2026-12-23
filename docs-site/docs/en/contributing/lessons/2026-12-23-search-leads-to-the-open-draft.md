### A blocked action still leads to what blocks it

- **What happened:** A message in the global search lost Reply and Forward as soon as its conversation had an open draft. Nothing said why, and the draft was not reachable from the hit.
- **Root cause:** The search asked "may a new draft be created?" and left the Actions out on "no". The Action itself could already open an existing draft, but nobody could press it.
- **Error class:** Hiding an action whose obstacle the action could lead to.
- **Guard:** `search-lookup.integration.test.ts` puts an open reply, an open forward and a mail being sent into a conversation and checks what each hit offers and that Reply opens the draft that is there.
