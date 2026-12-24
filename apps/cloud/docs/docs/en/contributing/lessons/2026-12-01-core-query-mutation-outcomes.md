### A mutation keeps its write outcome separate from the next page or read

- **What happened:** Migrated screens could release their controls before document navigation finished, show data from an earlier query source, hide a server's failure reason, or show an empty list after a failed first read.
- **Root cause:** Request completion was treated as completion of the whole interaction, while retained query data and follow-up reads were treated as the current resource or write outcome.
- **Error class:** A transport lifecycle is mistaken for the user action's lifecycle.
- **Guard:** Core browser regressions pin pending controls after navigation starts, confirmation before deletion, successful cleanup despite a failed follow-up read, the absence of an empty state after a failed first read, and server messages on rejected commands. Delete dialogs exclude loading, refreshing, stale and failed catalogs before rendering or capturing a write intent.
