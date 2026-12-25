### A failed refresh was reported as a failed action

- **What happened:** Mail said that a conversation could not be assigned, or its status not changed, although only the refresh after the change failed.
- **Root cause:** The catch of the refresh reused the title of the action's failure.
- **Error class:** A later step of a successful action fails and is reported with the words of the action.
- **Guard:** `mail-v2-refresh.browser.test.ts` fails each refresh after an action that worked and checks the title, and that "Try again" only reads.
