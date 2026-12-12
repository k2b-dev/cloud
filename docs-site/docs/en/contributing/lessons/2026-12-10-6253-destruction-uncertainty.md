### Every error path must preserve an unresolved removal outcome

- **What happened:** A removal with a lost completion could appear pending after retry, even when the row was already gone. Queue failures, cancellation and later refusals could preserve that misleading result.
- **Root cause:** Terminal handlers could leave in-flight items marked running, and retry treated those items as never started. Uncertainty was normalized in some paths but lost in others.
- **Error class:** Losing uncertainty across asynchronous retries and terminal transitions.
- **Guard:** Destruction-job integration tests exhaust a real NATS delivery after storage commits and checkpoint persistence fails. They retain completed and unknown items through terminal failure, queue outage, retry and cancellation. Further regressions cover orphaned checkpoints, bounded recovery, permission changes between items and cancelling an older failed job while another job is active.
