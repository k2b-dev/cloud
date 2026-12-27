---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

Cloud keeps the content of its own mail that gives access to an account only until that mail is sent. This covers email sign-in links and codes, password resets, and the welcome mail with a temporary FreeIPA password. The send log, `cld admin outgoing-mail log show --content`, and the admin API show the entry and the reason, and never the text, also while the mail waits. The content is removed when the mail is sent, fails for good, or is cancelled. Of the mail server's answers, the entry of such a mail keeps the status codes. The update also removes the text, HTML, and headers of such mail from the send log, logs how many entries it found, and keeps the entries. Upgrade Core before the other applications. All other mail keeps its content until content retention, as before.
