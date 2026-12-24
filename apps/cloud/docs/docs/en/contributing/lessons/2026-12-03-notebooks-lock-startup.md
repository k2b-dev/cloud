### Prepare the note restore lock before serving restores

- **What happened:** The first in-place note restore provisioned its NATS mutex inside the request.
- **Root cause:** The lazy restore mutex was first declared by `restoreInPlace`, after startup had already provisioned the known resources.
- **Error class:** Lazy request resources escape startup readiness.
- **Guard:** A real-NATS lifecycle integration test checks that startup prepares the restore mutex, its first acquisition sends no `STREAM.CREATE`, and provisioning failure rejects startup before workers start. Both guards fail with the previous startup logic.
