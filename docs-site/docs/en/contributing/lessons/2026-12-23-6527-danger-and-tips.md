### Deletions asked in blue and symbols named by the browser

- **What happened:** Most questions before a deletion, a removal or a revocation showed a blue button, and icon buttons said their name in the browser's own small, slow hint.
- **Root cause:** `danger` on a question is optional and nothing noticed when it was missing. The parts of `@k2b/ui/v2` set `title` on their symbols, and applications copied that for symbols of their own.
- **Error class:** An optional marker or a browser default stands in for a shared contract, so each new place repeats the gap.
- **Guard:** The `confirm-danger` check reads the words of questions, primary buttons and menu entries, in the source and in the message catalogs, and reports one that takes something away and is not red. It does not read a quiet button, which may only open such a question. The `icon-controls` check reports a `title` on a v2 symbol. The showcase test opens every example and expects no control without words to carry a `title`.
