### Repeating an approval could start another activation

- **What happened:** A second click on Approve and update could queue another activation for the same decision.
- **Root cause:** The approval service returns the existing receipt when a caller repeats a successful decision.
- **Error class:** A replayed decision triggers a new side effect.
- **Guard:** `activation.integration.test.ts` repeats the combined action and checks that only one activation exists. It also checks that a pause prevents the pending switch.
