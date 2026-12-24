---
"@k2b/cloud": minor
---

`mail.send` and `mail.enqueue` accept `acceptWithinMs`, which limits the whole call until the mail is accepted, including checks, attachment uploads, and waits for database locks. A mail that was not accepted within the limit is not accepted later either. Every error of both calls now says in `error.acceptance` whether nothing was recorded (`not_accepted`) or the outcome is open (`unknown`) and a retry with the same `key` settles it. Error codes and `signal` are unchanged.
