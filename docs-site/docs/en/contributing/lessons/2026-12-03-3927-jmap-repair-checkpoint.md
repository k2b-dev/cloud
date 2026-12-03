### A long repair cannot rely on an expiring counter

- **What happened:** A JMAP account could repeat repairs without reporting that its server still referred to unknown folders.
- **Root cause:** The only record of a committed repair was a Valkey counter with a 15-minute TTL; a scan could outlive it.
- **Error class:** A durable background state machine depends on shorter-lived retry history for its termination condition.
- **Guard:** Account-job integration deletes or resets the counter during and after a repair and permits one delta before requiring `JMAP_FOLDERS_UNRESOLVED`, visible degraded health, and no second repair. The checkpoint retains the repair through the running scan and a stall window after completion. Hydration guards also require a live lease before account-health writes and a queued delta for missing sources even when the batch fails. Folder-created-during-repair guards require successful delta recovery. Repair backoff persists across lost counters and doubles the existing stall pause until the scan restart limit; actual folder deltas reset it. Scheduler and direct-enqueue guards exclude JMAP folders from IMAP jobs; 429 probes preserve the sync-run history.
