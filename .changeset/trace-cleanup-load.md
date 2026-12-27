---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

Cleaning up old traces costs far less. Core still removes traces and minute counts that are older than `logs.trace_retention_days` every five minutes, but it checks the size limit `logs.trace_max_bytes` only once an hour, in the new job "Trace size check". The tables can therefore be larger than the limit in between. The check no longer loads large values to measure them. Both jobs report to NATS every 24 seconds instead of after every few pages, so large trace tables no longer cause thousands of writes there, and a slow step no longer lets a second worker start the same run. The limit now counts each row a little smaller than before, so slightly more history fits into it.
