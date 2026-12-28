---
"@k2b/cloud-product": patch
---

Proxy Auth now asks Cloud who calls instead of working out the person by itself. Who gets through, and the user, email and groups that a protected service receives, stay the same. An account with rights of its own never passes, also when it belongs to a person or is in an allowed group.
