---
"@k2b/cloud-product": patch
---

Mail no longer starts a job for every folder each minute. It looks into all folders of a mailbox with one job, and only a folder that may have changed gets a job of its own. A mailbox without new mail writes only a few entries a minute to NATS, however many folders it has. A look does not reserve the mailbox, so a send or move never waits for it.
