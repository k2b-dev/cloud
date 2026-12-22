### Closing a filtered phone menu could lose the selected link

- **What happened:** Selecting a link after filtering an open menu closed the menu and left the person on the previous page.
- **Root cause:** The phone menu managed its own history entry. Closing it restored the previous query, which the pending link treated as a competing navigation. The shared dialog could also remove the filtered page after a second dialog or a trip through browser history.
- **Error class:** A transient menu and its caller disagree about when navigation starts.
- **Guard:** `mobile-navigation.browser.test.ts` filters an open menu and checks that one tap opens the link and Back restores the filtered page. `dialog-history.behavior.test.ts` checks nested dialogs, reopening after Back and Forward, and leaving during a return.
