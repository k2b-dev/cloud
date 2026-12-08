### Native acceptance owns its image tag

- **What happened:** Parallel acceptance runs built different checkouts under the same image tag.
- **Root cause:** A later build could replace the tag before another run started its container.
- **Error class:** A shared mutable build name does not identify a run's verified source.
- **Guard:** Each native acceptance process uses a unique image tag and removes that exact tag during cleanup.
