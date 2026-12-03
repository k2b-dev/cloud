### A lazy mutex made the first Files request provision its stream

- **What happened:** Files declared its root and upload mutexes only when a request first acquired a lock, putting broker stream creation in a request with a five-second wait budget.
- **Root cause:** Cloud's final startup readiness check provisions declared Sync resources, but the Files `lazySync` factories had not run. The first `mutex.acquire()` therefore had to provision the mutex's KV stream.
- **Error class:** A request dependency is prepared lazily after application readiness, charging cold provisioning to the first request.
- **Guard:** Files awaits both mutex handles' `ready()` during `lifecycle.start`, before registering previews or starting maintenance. A NATS integration test meters `STREAM.CREATE`: startup creates the shared stream, then the first immediate root, waiting root, and upload acquisitions create none. Another test refuses stream creation and requires startup to reject before maintenance starts. Lock budgets and retry policies stay unchanged.
