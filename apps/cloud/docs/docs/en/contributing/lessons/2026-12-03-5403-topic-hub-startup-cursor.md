### A live-only subscription can start after the event a test expects

- **What happened:** The topic dead-letter budget integration test in #5403
  hit its 30-second timeout while waiting for one event.
- **Root cause:** The test started a live-only hub without a cursor, slept for
  200 ms, and published its only event. The hub anchors its live tail at the
  head it reads during startup. If that read finishes after publication, the
  event belongs to history and is skipped. A held head read reproduces the
  timeout even though the dead-letter limit is already lowered to 64 KiB.
- **Error class:** Using elapsed time as proof of asynchronous subscription
  readiness when delivery depends on the subscription's starting cursor.
- **Guard:** The integration test holds the real broker head read until the
  publish is acknowledged. The subscription starts from cursor zero so the
  retained event is delivered regardless of startup ordering. It checks the lowered
  dead-letter limit before publishing, proving the hub remains the topic's
  first provisioning use. The namespace stays unique and the 30-second test
  timeout is unchanged.
