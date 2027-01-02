---
"@k2b/cloud-product": patch
---

Large uploads and downloads in a machine storage no longer stop after 30 seconds when a service account or Code began them through Cloud. They go on until their own deadline, as long as the API key, the sign-in of the service account or the mandate behind them is valid. For a service account that signs in through OAuth, Core must run this version too.
