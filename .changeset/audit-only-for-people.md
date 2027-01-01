---
"@k2b/cloud": patch
---

`audit.recordResult()` now records a refusal with the code `ONLY_FOR_PEOPLE` as denied. Before, it recorded such a refusal as failed.
