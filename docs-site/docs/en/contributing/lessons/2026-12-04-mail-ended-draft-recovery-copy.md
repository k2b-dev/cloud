### Keep saved device input reachable after its draft ends

- **What happened:** Refused device input survived send and discard in the database, but the recovery action required an editable draft. Its author could no longer continue writing from that saved copy.
- **Root cause:** Storage retention and the recovery entry had different lifecycle contracts. The composer hid recovery after the source stopped being editable, and restore could only replace that source's content.
- **Error class:** A retained recovery artifact loses its usable recovery path when its parent changes lifecycle.
- **Guard:** Real-database tests create refused device input through Rest, then open its explicit copy after send, scheduling or discard. They require a separate new draft, an unchanged source, author-only access, stored copies, and one result for concurrent retries. Ordinary copies are refused. The browser guard exercises a visible refusal and retry from the existing draft reader; CLI and SSR guards use the same permission-aware recovery service. New copies carry an explicit refused-input marker; legacy or other copies are never inferred or converted.
