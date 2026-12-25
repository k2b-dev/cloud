---
"@k2b/cloud-product": patch
---

Many slow requests at the same moment no longer pause the gateway. Before, when about 250 requests to an app with several replicas all took longer than 1.5 seconds, requests to every other app could wait for up to half a second too.
