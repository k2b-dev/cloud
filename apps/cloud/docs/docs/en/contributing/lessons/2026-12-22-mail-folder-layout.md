### Changing a mail folder forced two extra layouts

- **What happened:** Switching folders in a large mailbox took longer on a phone, even before the request left the browser.
- **Root cause:** Closing the mobile menu checked a sliding sheet for CSS transitions. Selecting another folder measured the same sticky mailbox heading again. Each read forced WebKit to lay out the page.
- **Error class:** A navigation performs synchronous layout work for elements whose state cannot require it.
- **Guard:** The Mail browser tests observe the closed sheet and the sticky tree during a real folder change. They also switch mailboxes to check that the new heading stays visible.
