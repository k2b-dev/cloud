### Retention pruning reordered idle Mail drafts

- **What happened:** Pruning the shared draft log gave idle drafts the maintenance timestamp and changed their list order without an edit.
- **Root cause:** The generic update trigger treated an idle coverage proof as a draft change.
- **Error class:** Background bookkeeping changes a user-visible modification timestamp.
- **Guard:** The retention integration test checks that real pruning advances coverage while preserving updatedAt, revision and the document cursor. It also checks that content and state updates still touch the timestamp, including an update that changes coverage and content together.
