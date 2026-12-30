---
"@k2b/cloud-product": patch
---

Mail no longer starts a job for every folder each minute. It first looks into all folders of a mailbox with one command, and only a folder that may have changed gets a job. A folder without new mail then writes nothing to NATS. A look does not reserve the mailbox, so a send or move never waits for it. This needs a mail server that offers `LIST-STATUS` and `CONDSTORE`. For any other server nothing changes. While any mailbox cannot check all its folders within a minute, and for some minutes after somebody refreshed a mailbox with many folders, Mail starts the jobs of all mailboxes as before.
