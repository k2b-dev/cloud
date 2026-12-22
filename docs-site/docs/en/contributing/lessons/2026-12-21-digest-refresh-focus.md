### An activity refresh lost focus inside an expanded event

- **What happened:** A newly arrived event left the previous event open but moved focus from its link or download button to the page.
- **Root cause:** The event ID kept the row mounted. The refreshed content replaced the focused control inside it.
- **Error class:** A stable list item can still lose focus when its children change.
- **Guard:** `digest-timeline.browser.test.ts` refreshes a focused link, an end action and an expanded detail on a phone and a desktop. It also checks changed destinations, duplicate names, removed actions and focus that has already moved elsewhere.
