### A healthy NATS server held up the operations overview

- **What happened:** After the shared service states expired, the overview waited a second and showed NATS as unavailable even when the server answered immediately.
- **Root cause:** Both NATS broadcasts collected replies for 1.5 seconds. The overview allowed only one second for the check.
- **Error class:** A child operation always waits longer than its caller's deadline, even when it has all the data it needs.
- **Guard:** `infrastructure/sections.test.ts` holds both broadcasts open. The overview must finish with matching process and JetStream reports from all expected nodes, keep waiting for missing reports and leave the full diagnostics window intact.
