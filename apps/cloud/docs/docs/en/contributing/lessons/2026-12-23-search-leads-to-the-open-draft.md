### A blocked action says what blocks it

- **What happened:** A message in the global search lost Reply and Forward as soon as its conversation had an open draft. Nothing said why, and the hit did not lead to the draft.
- **Root cause:** The search asked "may a new draft be created?" and left the Actions out on "no". Reply could already open an existing draft or name the obstacle, but nobody could press it.
- **Error class:** Hiding an action that could explain or resolve its own obstacle.
- **Guard:** `search-lookup.integration.test.ts` puts an open reply and an open forward into a conversation. It checks what each hit offers, that Reply opens the draft for its message, and that another message gets the reason.
