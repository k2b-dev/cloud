### Mail draft locks must be ready before the first editor

- **What happened:** The first draft lease operation provisioned its NATS mutex resources inside the request.
- **Root cause:** The two lazy mutex factories were first called by lease operations, so startup's provisioning pass had no declarations to prepare.
- **Error class:** Lazy request resources escape startup readiness.
- **Guard:** Mail's lifecycle integration test uses real NATS to check that startup declares and prepares both mutexes, their first acquisitions send no `STREAM.CREATE`, and provisioning failure rejects startup before workers start. Both guards fail with the previous startup logic.
