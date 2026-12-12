### Done and Later left the mail list only after two requests

- **What happened:** In the inbox, "Als erledigt markieren" and "Später" changed nothing for as long as the server
  took to answer. The row left the list only after a second request, the reload of the list. In production the
  write alone takes about half a second. Archive, Delete, Move, Read and Flag reacted at once.
- **Root cause:** The triage actions take a row out of the list before they send their request, and bring it back on
  a failure. The work changes (`submitCompletion`, `snoozeSelection`) waited for the answer and then for the reload,
  because only the server knew whether the list leaves out done and snoozed conversations (`mailListingOpenOnly`).
- **Error class:** An action that changes list membership waits for the server before the list changes, when the
  browser could decide the change with the server's own rule.
- **Guard:** The page says whether its list shows open work only (`MailboxPageData.listOpenOnly`, from the server's
  rule). `mailWorkChangeLeavesListing` in `folder-display-rules.ts` decides, beside the server's view conditions,
  whether a done, reopened or snoozed row leaves the list. Done and the selection's Later take such a row out at once
  with the triage actions' leave and bring it back when the server refuses. `mail-v2.browser.test.ts` holds the
  server's answer and checks that the row is gone, and that a refused Done brings it back with the reason.
  `open-work-lists.integration.test.ts` checks the flag for All mail, a folder, a filing folder, a work view and a
  text search.
