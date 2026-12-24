### A frame handshake is not its first document load

- **What happened:** The Core Code message-contract browser test in #5362
  sometimes timed out waiting for its body script to send messages.
- **Root cause:** The host could hand over its port before the additional test
  listener in the body existed. The real bridge listens in the head. Its early
  `ready` reply also marked the first load as complete, so the actual first
  `load` was treated as a reload and replaced the document. Holding a print
  stylesheet reproduces this replacement on the old host. The original CI
  timeout does not distinguish these two ordering failures.
- **Error class:** Counting protocol readiness as document completion, and
  sending a one-shot event before its test listener is observable.
- **Guard:** A browser regression holds a print stylesheet until the real bridge
  answers a theme update, then checks that the first load keeps document state
  and that a later reload still requests the route. The message-contract fixture
  holds the host script until its listener reports readiness and waits for the
  host's refusal reply instead of a timer. Test budgets remain unchanged.
