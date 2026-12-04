### Hydration progress must survive new arrivals

- **What happened:** Hydration compared a quiet deadline made by an application clock against the database clock. Frequent envelope arrivals also restarted an unfinished deep scan, delaying retry bodies behind unreadable messages.
- **Root cause:** Scheduling used two clocks, and one cursor represented both progress through the backlog and a request to check the newest messages. Requests erased that cursor when queued, begun or completed.
- **Error class:** Clock skew in distributed scheduling and starvation caused by resetting durable progress.
- **Guard:** A skewed-process-clock integration case checks the deadline against database timestamps. Cursor cases cover arrival/completion races, repeated arrivals during a deep retry scan, and alternating progress for both new and older work. The scheduling guard hydrates an older retry behind 6,000 unreadable rows while every delivery receives another arrival. Existing SQL pins keep ordinary hydration costs bounded. Both cursors use the existing generation-tagged JSON and the existing per-delivery row, time and source-batch limits.
