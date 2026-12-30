---
"@k2b/cloud-product": patch
---

Mail can read the original of a message from a compact form that names its large attachments instead of repeating them. Nothing changes for stored messages: Mail does not write this form yet. When an attachment that belongs to such an original is missing or was changed, the message inspector and `cld mail message source` say that the original cannot be built, and a download breaks off instead of leaving a wrong file.
