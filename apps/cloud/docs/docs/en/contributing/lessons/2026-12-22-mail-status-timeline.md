### Recent mailbox activity still used a table inside Settings

- **What happened:** The mailbox status tab used three columns for a short history that other Mail views show as a timeline.
- **Root cause:** The tab rendered maintenance commands through the old table and used its empty cell for the last synchronization time.
- **Error class:** A nested view keeps its own presentation of a shared history.
- **Guard:** `MailOperationalSettings.behavior.test.tsx` checks the timeline from loading through a failed request and retry. The mailbox settings test in `mail-v2.browser.test.ts` starts synchronization, checks the new entry, and measures it at phone width.
