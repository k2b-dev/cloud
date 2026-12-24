### A fresh DNS answer can still name a stopped process

- **What happened:** Per-request DNS refresh removed a long cached-address outage, but a Docker/Core replacement series still had one, zero and one isolated failed probes at a two-second client deadline.
- **Root cause:** Docker briefly returned the stopped replica while detaching its network. Connections there first returned refusal, then stalled. The stalled probes began after the container ended but before Docker stop completed; this interval measured 203, 301 and 265 milliseconds across three switches.
- **Error class:** Reusing a just-refused address because discovery has not yet caught up with process termination.
- **Guard:** `packages/gateway/src/upstream.test.ts` keeps returning the refused address and requires later requests to prefer a current alternative, including non-replayable POST requests. It also checks expiry and immediate recovery when only one address is returned. The state retains only the last refusal per origin for one DNS-wait budget; timeouts and accepted work are never replayed.
