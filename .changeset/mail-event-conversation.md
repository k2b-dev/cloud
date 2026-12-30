---
"@k2b/cloud-product": minor
---

The event for a new mail, `mail.message.received`, names the conversation of the mail as its `group`. Code and agents can keep all mails of one conversation together. Two mails of one conversation name the same one, also when they arrive at the same moment, and each mailbox names its own. The older mails that Code catches up with name the conversation in which they are today. Saved Code versions run unchanged. Update Core before Mail: with an older Core, the events of new mails wait until it is updated.
