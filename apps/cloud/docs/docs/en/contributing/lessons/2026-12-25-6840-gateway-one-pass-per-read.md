### Many slow requests paused the whole gateway

- **What happened:** When 250 slow requests to an app with several replicas arrived at the same moment, the gateway stood still for up to half a second, and requests to all other apps waited too.
- **Root cause:** After 1.5 seconds without an answer, each request looks for its address in the kernel's table of connections. Requests that asked at the same time shared the read of the table, but each one split and searched the whole text again, on the event loop.
- **Error class:** The input of a costly step is shared, but the step itself still runs once per caller, so the work grows with callers times data.
- **Guard:** `apps/cloud/services/gateway/src/kernel-connections.test.ts` lets 150 questions about three addresses arrive at the same moment and counts the passes through the table. It requires exactly one, so it does not depend on the speed of the machine.
