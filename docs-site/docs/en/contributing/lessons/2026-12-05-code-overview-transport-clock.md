### Keep transport correctness independent of runner speed

- **What happened:** The Code overview transport integration test returned a partial page on busy CI runners and blocked unrelated pull requests.
- **Root cause:** Its identity and SQL-count assertions required 50 real HTTP owner reads to finish within each provider’s 400 ms wall-clock allowance. A slower runner correctly exhausted that allowance; neither permissions nor the SQL shape had changed.
- **Error class:** A correctness fixture treats shared-runner throughput as deterministic behavior.
- **Guard:** The transport fixture controls timer delivery while asserting identity, complete results and the unchanged 601/1,202 statement pins. Separate stalled-provider and cancellation tests retain real deadlines. Real-clock latency samples report incomplete pages instead of failing a correctness check.
