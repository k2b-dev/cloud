### An account source call waited without bound for another write's lock

- **What happened:** While another write of the same account source held the source row, for example Core's own directory sync, `accountSource.status()` and the other account source calls waited for it without a time limit. A source application that called them inside its own deadline, such as an account request approval, kept its own locks past that deadline.
- **Root cause:** The account source transactions set no `lock_timeout`, and the platform's database client sets none by default.
- **Error class:** A platform call that waits on a database lock without a bound derived from its callers' budget.
- **Guard:** Every account source transaction sets `lock_timeout` to `SOURCE_LOCK_WAIT_MS`, the request idle timeout; a call that waits longer answers `account_source_unavailable` with status 503. The integration test holds the source row and checks the bounded answer.
