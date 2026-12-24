### Adding trash status must preserve the read budget

- **What happened:** Showing pending record removals added a third Postgres statement to trash get and list, breaking their existing two-statement budget.
- **Root cause:** The new status lookup ran separately from the actor directory projection already needed by both readers.
- **Error class:** A bounded feature lookup still increases the statement cost of an established read path.
- **Guard:** Actor names and pending removal state now share one statement after authorization. Trash integration tests retain the two-statement pins, and the HTTP integration suite also pins reads with a pending removal while checking its visible state and actor name.
