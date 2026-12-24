### Presence codes must be tested across a controlled window boundary

- **What happened:** App-PWA registration takeover intermittently refused the previous presence code with `PRESENCE_REQUIRED` in CI (#5053).
- **Root cause:** The test calculated a previous-window code using the database clock, then submitted it in a later transaction. The failing run crossed the 18:01:00 UTC boundary between those steps, making the code two windows old and correctly rejected.
- **Error class:** A real-time window changes between fixture creation and validation.
- **Guard:** The registration integration test scopes and restores a spy on the service database clock. It generates a code one millisecond before rollover, advances exactly to the boundary, checks the new code and expiry, rejects a distinct two-window-old code, and accepts the code shown before rollover. Transaction commit deadlines and the attempt budget remain unchanged.
