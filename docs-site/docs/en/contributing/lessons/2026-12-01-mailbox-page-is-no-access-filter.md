### Mailbox discovery pages hid valid sending targets

- **What happened:** New message could report no writable mailbox, and the From picker could omit a valid sending mailbox, when 200 more recently updated mailboxes filled the discovery page.
- **Root cause:** Compose filtered readable mailboxes for mailbox-wide write after the limit. The sender picker requested write before the limit but filtered out assigned-only access afterwards.
- **Error class:** A bounded discovery page is filtered as though it were the complete set of authorized targets.
- **Guard:** `mailbox-compose-targets.integration.test.ts` puts the only mailbox-wide writable mailbox behind 200 read-only or assigned-only mailboxes and checks the real compose data and sender picker. `listMailboxes` documents that permission and scope filters must run before the limit; the compose render test also checks those query arguments.
