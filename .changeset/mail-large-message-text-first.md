---
"@k2b/cloud-product": minor
---

A new message with a large attachment appears in Mail together with its text, as small ones do. Its attachments are listed by name while they load and open once they are there, without a reload. If a download fails, the message says so and offers to try again. A message above 128 MB shows its text and says that its attachments are too large. While attachments load, forwarding with them and opening them say so. Agents can read the text at once with `waitForText` and learn from `attachmentsState` whether the attachments still load.
