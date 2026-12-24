---
"@k2b/cloud-product": patch
---

While an app adds, restarts or stops replicas, requests no longer fail with "app unavailable" as long as one replica accepts connections. This includes saving and uploads.
