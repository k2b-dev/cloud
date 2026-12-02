### Waiting for you on v2 lost the focus and rebuilt its rows

- **What happened:** On Gustav's v2 page, "Load more" under Waiting for you left the focus on the page's body, and every live change built the loaded rows anew, so a focused button vanished under the person's hand. A failed read changed only the button's words.
- **Root cause:** The v2 view took the shared state of the v1 view (`createWaitingPage`) but not the two things the v1 markup gave it: the element in which the controller finds a new row, and an alert. Its rows came from a function call inside the JSX, which reads the entries where it stands; a change of the entries ran the call again and replaced the whole list.
- **Error class:** A view rebuilt on shared state keeps the state but not the behaviour its old markup carried (focus, announcements, stable rows).
- **Guard:** `v2/AssistantWaitingV2.behavior.test.tsx` holds the view to the behaviour the v1 view is tested for: focus after loading more, the same row element and focus across live changes, an alert and a retry after a failed read, and one name per button.
