---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

Every app can build its missing database indexes in the background again. Before, only the first app that built an index could take the shared lock, and the others kept running with slower queries.
