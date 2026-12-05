### Functional replica checks missed a sustained routing regression

- **What happened:** Gateway requests could fail for seconds during a replica replacement even when a new replica was healthy (#5660). Functional cross-replica checks did not compare release and main latency under the same arrival pattern.
- **Root cause:** The nightly scale acceptance covered individual functional scenarios, without a repeated release-versus-main load comparison and measured latency envelope.
- **Error class:** A successful functional scenario leaves performance and short failure windows unmeasured.
- **Guard:** The nightly `gateway-load` job records five release/main pairs through real gateway and Core images, including replica swaps. Phase-specific latency limits come from release variability; error counts cannot exceed the release high-water mark. `scripts/gateway-load-metrics.test.ts` proves that latency regressions, new isolated failures and incomplete loads fail the comparison.
