### Gate background SQL during a process-wide measurement

- **What happened:** The zero-SQL guard for a coalesced IMAP push intermittently counted the hydration publisher’s periodic SELECT.
- **Root cause:** The SQL meter counts the whole process; the hydration publisher’s one-second pass ran in the same process.
- **Error class:** Background work contaminating a process-wide statement measurement.
- **Guard:** A zero-SQL window gates every background SQL source the process started; the test asserts the gate intercepted it. The actual coalesced push must still submit its request marker and execute zero SQL statements.
