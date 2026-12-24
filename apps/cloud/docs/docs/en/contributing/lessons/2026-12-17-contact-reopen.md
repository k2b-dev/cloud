### Reopening a Contact Showed Old Details

- **What happened:** Closing a contact and reopening it on a phone briefly showed its previous details and edit button while the new request was pending.
- **Root cause:** The query retained its last response. The directory matched the two IDs even after the selection had been cleared.
- **Error class:** A retained response outlives the selection that authorized its display.
- **Guard:** A browser test holds the second request and then returns 403. The memo and edit action must stay out of the page until the new selection has a successful response.
