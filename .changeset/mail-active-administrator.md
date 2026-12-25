---
"@k2b/cloud-product": patch
---

A mailbox always keeps at least one administrator with an active account. Before, you could remove or lower the last one when the only other administrator was an expired or locked person, a disabled service account, or a group without an active member. Mail now refuses that and says what to do, in English and German. API keys bound to the mailbox no longer count as administrators. Existing mailboxes are not changed.
