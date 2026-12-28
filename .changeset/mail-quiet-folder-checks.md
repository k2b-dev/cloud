---
"@k2b/cloud-product": patch
---

Mail checks all folders of a mailbox in one job each minute instead of one job for each folder. A mailbox without new mail writes only a few entries a minute to NATS, however many folders it has. Folders are checked as often as before, the Inbox first, and a send or move still waits for one folder at most. During the update, processes of the old and the new version can run side by side.
