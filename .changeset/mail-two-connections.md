---
"@k2b/cloud-product": patch
---

Mail: forwarding a message and checking a sender address no longer block each other when all database connections of Mail are in use. Before, each of these actions waited for one more connection that only the others could release. In the browser they failed after five seconds, and a check that ran in the background got stuck. An installation with two database connections could reach this with two people.
