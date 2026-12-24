### Give access proposed Edit for changing a comment that View allows

- **What happened:** When a mailbox's Code was refused changing or deleting an internal comment, "Give access" on its Code page proposed Edit on the mailbox, although Mail checks only View and authorship for both Actions. The Code account would have received more than the refused Action needs.
- **Root cause:** Mail names the Actions whose service checks View in its own exception list. Comment create was in it; comment update and delete were not.
- **Error class:** A hand-kept exception list mirrors service checks that no test can read, so a new or overlooked operation falls back to the stronger default.
- **Guard:** `packages/mail/src/frontend/_components/v2/mail-code-access.test.ts` pins both comment Actions to View and checks that every exception names an operation the manifest declares at a mailbox; the list's comment now promises only that. No test can compare the list with the level a service checks; a new Action at a mailbox that checks View must join the list in the same change.
