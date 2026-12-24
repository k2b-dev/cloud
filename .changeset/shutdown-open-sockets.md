---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

An application that stops closes its open live connections first, so browsers reconnect to a running replica at once. Before, a restart waited up to 30 seconds for open tabs, and a container with a shorter stop time was killed before it had cleaned up. Requests that already run still finish.
