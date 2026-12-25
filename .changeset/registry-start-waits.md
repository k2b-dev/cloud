---
"@k2b/cloud-product": patch
"@k2b/cloud": patch
---

An app that starts while NATS does not answer waits up to two minutes and tries again, instead of ending after a few seconds. It reports ready only after it is registered, logs each failed attempt once, and stops at once when asked. If the wait was in vain, one line says what it waited for.
