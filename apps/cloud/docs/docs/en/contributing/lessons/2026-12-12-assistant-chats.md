### Chat lists need an explicit way to recover

- **What happened:** Later pages failed silently and an update could replace search results.
- **Root cause:** The feed expected rejected promises while the query exposed errors as state. Live updates reused a completed term.
- **Error class:** Lost asynchronous errors and stale request ownership.
- **Guard:** Dialog and installed app browser tests fail a later page. The search behavior test delivers a revision during a pending request.
