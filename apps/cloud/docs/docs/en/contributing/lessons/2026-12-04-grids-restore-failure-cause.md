### Preserve the cause behind a retryable restore response

- **What happened:** Intermittent backup-restore failures returned a generic retry message without recording the storage error that caused it.
- **Root cause:** The service converted every engine failure to an unavailable response and discarded its code and message.
- **Error class:** A transport boundary hides the evidence needed to diagnose a failed state transition.
- **Guard:** The failed-restore integration case checks the warning's base, versions, engine code and cause. The client keeps its retryable response. Five fresh-main base-suite runs also check the preceding locked-generation fix.
