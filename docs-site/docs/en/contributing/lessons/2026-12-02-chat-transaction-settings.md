### A transaction must not borrow a second connection for its settings

- **What happened:** The Chat message integration file stalled in its first concurrency case, then every later case reached its 120-second deadline (#5115).
- **Root cause:** Permission checks received a transaction but read the discovery setting through the global pool. A cache miss could wait for a free connection while the transactions occupied the pool. A VM regression reproduced this wait by reserving the entire pool and clearing that cache entry.
- **Error class:** A transaction exhausts its own connection pool through a nested connection borrow.
- **Guard:** The integration regression checks a cold-cache permission read with every pool connection reserved and a named five-second deadline. Discovery reads in transaction-aware helpers use the supplied connection. The open-writer fixture names its waits, forwards early writer failures, and releases and drains both writers in `finally` so a failed assertion cannot retain the lock.
