### Interrupted base purges waited for manual recovery

- **What happened:** A process interruption during physical base removal left its durable purge intent, grants and Code owner cleanup unfinished until someone retried the request.
- **Root cause:** The request committed an intent before external deletion, but no existing maintenance task resumed that intent.
- **Error class:** Durable intent without automatic recovery.
- **Guard:** The trash integration suite interrupts a purge after external deletion and verifies grace, replica exclusion, bounded recovery, persistent backoff and exactly one owner-deletion report and completion audit. The existing minute maintenance tick resumes accepted intents under the base lock.
