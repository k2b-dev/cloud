### Admin summaries must preserve partial results and failure causes

- **What happened:** Storage checks lost their cause, usage labels confused packages with application IDs, and model-class cost totals appeared complete when some calls had no cost. Bucket listings could outlive their request.
- **Root cause:** Checks persisted only a step, labels used the wrong identity, SQL sums ignored null costs, and native S3 listing provided no request cancellation.
- **Error class:** Lossy administrative summaries and unbounded request work.
- **Guard:** Storage failure sanitization and persistence tests, package-name tests, mixed-cost and exact 14-day boundary integration tests, the existing SSR SQL meter pins, and listing cancellation and deadline tests.
