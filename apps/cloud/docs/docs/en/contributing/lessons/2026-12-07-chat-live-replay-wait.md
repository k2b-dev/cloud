### A Chat live-store assertion ran before replay finished

- **What happened:** An unrelated pull request failed because the Chat replay test
  observed an empty message list while the model expected 21 messages (#5939).
- **Root cause:** Fixed `settle()` calls counted elapsed timer turns rather than
  completed replay. The SSR snapshot already supplied the expected watermark,
  but replay publishes its messages only when the subscription is caught up.
- **Error class:** An asynchronous test treats elapsed time as proof of completion.
- **Guard:** Convention: wait on state, not on settle counts. The live-store tests
  use bounded `until()` waits for a live, caught-up conversation at the model
  revision and for current sidebar revisions before comparing the full model.
  Checks that expect no state change first wait for delivery of a covering
  stream cursor. All message, metadata, access and leak assertions remain intact.
