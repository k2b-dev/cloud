---
"@k2b/cloud": patch
---

When an action refuses a caller with the code `ONLY_FOR_PEOPLE` because it needs a person, the audit log now records the refusal as denied. Before, it recorded it as failed. Actions that succeed are still recorded as allowed.
