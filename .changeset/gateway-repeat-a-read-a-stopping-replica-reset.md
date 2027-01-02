---
"@k2b/cloud-product": patch
---

While one replica of an app stops, a page or another reading request no longer fails when the stopping replica had not
taken it yet. The gateway sends such a `GET` or `HEAD` to another replica, once. Requests that change something are not
sent again.
