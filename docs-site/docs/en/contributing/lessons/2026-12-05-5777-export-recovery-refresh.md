### Refresh an export before deciding how to recover

- **What happened:** An expired export could loop on retry, and a reopened dialog kept offering an old snapshot.
- **Root cause:** Recovery used a cached job without refreshing its server state.
- **Error class:** A stale lifecycle snapshot selects an unrecoverable action.
- **Guard:** `export.browser.test.ts` covers retry conflict refresh, reopening, refused downloads, fresh export keys and a non-retryable storage refusal. `transfer-contracts.test.ts` and `transfers.integration.test.ts` pin the UTC filename in the dialog contract and HTTP download.
