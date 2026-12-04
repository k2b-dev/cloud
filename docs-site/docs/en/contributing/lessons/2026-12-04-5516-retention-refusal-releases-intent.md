### A policy refusal must leave preservation available

- **What happened:** Extending or disabling retention after a storage failure left a removal intent that blocked holds and restoration indefinitely.
- **Root cause:** A retry checked its policy again but kept the durable intent after refusing to remove the unchanged trash entry.
- **Error class:** A refused destructive operation keeps authority that prevents preservation.
- **Guard:** Retention integration tests inject storage failure, extend or disable the policy, retry, and prove that the intent disappears while hold admission and restoration work again. The service verifies the tombstone revision and deletion UUID under the base lock before cancelling the intent.
