### A new kind of activity showed its raw key

- **What happened:** After a file was attached to a task, the activity on the Spaces overview said "attachment added", in English for everyone and without the name of the task.
- **Root cause:** The server recorded the kind as free text. The overview kept its own list of sentences and showed the key of every kind it did not know, so nothing failed when a new kind came.
- **Error class:** A stable key reaches a person because two lists of the same kinds drift apart.
- **Guard:** `SPACE_ACTIVITY_ACTIONS` names every kind once. `activity.record` takes no other, and the overview's sentences are typed by it, so a kind without words does not compile. A test renders every kind in both languages. An entry of a kind that is no longer recorded says that the task changed.
