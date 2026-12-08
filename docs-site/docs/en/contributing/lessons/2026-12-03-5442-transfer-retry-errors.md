### Distinguish impossible retries from temporary transfer overload

- **What happened:** A transfer reservation larger than the entire owner budget returned temporary overload, and scratch cleanup text promised recovery before its files were eligible.
- **Root cause:** Retry checked aggregate usage without first checking whether the reservation could ever fit. Cleanup text ignored the sweep's process-start boundary.
- **Error class:** Recovery reports a temporary condition when its prerequisites require a configuration change or process restart.
- **Guard:** Integration tests distinguish an impossible reservation (413) from occupied capacity (429) and exercise three real NATS deliveries with ENOSPC, preserving the specific `unavailable` error at exhaustion. Cleanup messages state the process-start prerequisite.
