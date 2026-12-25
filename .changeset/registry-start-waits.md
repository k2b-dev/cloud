---
"@k2b/cloud-product": patch
"@k2b/cloud": patch
---

An app that starts while NATS does not answer waits up to two minutes and tries again, instead of ending after a few seconds. It reports ready only after it is registered, and logs each failed attempt once. If the wait was in vain, one line says what it waited for. An app that is told to stop during its start now ends at once with status 0, also as the first process of a container, where Docker had to kill it after 10 seconds. A running `setup` or `start` hook is cut off then, and `stop` is not called.
