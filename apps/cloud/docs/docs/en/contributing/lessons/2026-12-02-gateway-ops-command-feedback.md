### Operator commands keep their outcome when a request fails

- **What happened:** A network failure while canceling a workflow left no visible explanation. List filters kept old rows visible while reading a different result, and a manual run's failed outcome read could be confused with a failed start.
- **Root cause:** Workflow cancellation handled HTTP rejections but let transport failures escape. Lists and commands used separate busy flags and transport calls rather than one query or mutation lifecycle.
- **Error class:** A transport lifecycle is mistaken for the user action's lifecycle.
- **Guard:** Gateway-ops browser tests cover cancellation feedback and retry, confirmation before command execution, a failed outcome read that retries only the read, failed SSR log reads without hydration requests, and later-load row counts and heights at desktop and phone widths. The `v2-data-pattern` rule prevents new hand-made busy signals beside raw transports.
