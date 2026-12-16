### A Late Outage Report Could Outlive Its Shell

- **What happened:** An unavailable app could leave a spinner beside a message that the app was back.
- **Root cause:** A gateway response started in one shell, but its problem body arrived after disposal. The old shell could still open a persistent notice with no active status poll to close it. A second outage could also put a new notice beside the previous success.
- **Error class:** A continuation outlives the owner of its UI and retry queue.
- **Guard:** A behavior test replaces the shell while a problem body is pending. A browser test checks repeated outages, dismissal, recovery and the exact number of writes.
