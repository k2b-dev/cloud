### Pause unrelated publishers before measuring a request

- **What happened:** The zero-SQL guard for a coalesced IMAP push intermittently counted the hydration publisher’s periodic SELECT.
- **Root cause:** The SQL meter counts the entire process, while the hydration publisher runs on a one-second timer in that process. The guard ran after worker-driven cases, allowing unrelated hydration work into the measured window.
- **Error class:** Background work contaminating a process-wide statement measurement.
- **Guard:** Run the push guard before worker-driven cases, drain command workers, pause only the publisher timer and await its startup pass before rebinding SQL. Force that timer callback inside the measured window: it must stay paused while the real push submission still records its request marker and executes zero SQL statements. With the timer gate removed, the guard records the publisher SELECT and fails. Stop hydration before subsequent fairness cases and restore command workers in cleanup.
