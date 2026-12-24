### Mail no longer said that a mailbox had lost its server

- **What happened:** The rebuilt Mail workspace listed the stored messages as if everything was fine while the mailbox could not reach its server or its sign-in was refused. The former workspace showed a notice in both cases.
- **Root cause:** The new workspace did not read `mailboxHealthPresentation`, although the server still sent the state and the function still had tests. No browser test opened the new workspace with a mailbox in trouble.
- **Error class:** A rebuilt screen drops a state that only its predecessor showed.
- **Guard:** `apps/cloud/services/mail/src/frontend/mail-v2.browser.test.ts` opens the workspace with a disturbed and with a refused connection, as an administrator and as a member, on a wide and on a narrow screen. The nightly Mail smoke checks the notice and its way to the settings against a running Cloud.
