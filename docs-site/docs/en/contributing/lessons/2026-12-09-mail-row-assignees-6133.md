### A mail list row called its assignee "Unknown person" while no conversation was open

- **What happened:** In a mailbox list with no conversation open, a row assigned to someone showed "Unbekannte
  Person" and the initials "UP". The same rows showed the right name once a conversation was open.
- **Root cause:** The rows carried only the assignees' IDs, and the browser named them from the mailbox's assignable
  people. The server loads those people with an open conversation only (`loadSelectionDetail`) and sends an empty list
  otherwise. The browser fixture sent the people on every page, so no test saw the empty list.
- **Error class:** A browser fixture sends data the real server leaves out in that state, so a test passes on a page
  the server never renders. A row names something from data that belongs to another part of the page.
- **Guard:** Each list page names the people its rows are assigned to, once (`MailboxPageData.listPeople`, one
  statement for the whole page), and the browser names assignees from the pages' people. The Mail v2 browser fixture
  sends the assignable people only with an open conversation, as the server does. `mail-v2.browser.test.ts` checks the
  server HTML and the page after a view opened in place for the assignees' names. `large-mailbox.integration.test.ts`
  checks that a page names exactly the people its rows are assigned to and pins the extra statement, and
  `workspace-list.integration.test.ts` keeps the page within its byte budget.
