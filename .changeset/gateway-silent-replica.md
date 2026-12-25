---
"@k2b/cloud-product": patch
---

While one replica of an app stops, a page no longer waits for it. If the address of the stopped replica does not answer at all, the gateway sends the reading request to another ready replica after 1.5 seconds. A slow app still gets each request only once.
