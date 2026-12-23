### Spaces saved values different from the visible draft

- **What happened:** Saving a deadline or an estimate without typing could clear it. Changing items removed an unfinished comment.
- **Root cause:** The editors displayed fallback values, submitted separate state and owned drafts for less than the duration of the task.
- **Error class:** The displayed draft and the state used for submission have different lifetimes.
- **Guard:** The Space browser suite saves unchanged values, rejects invalid input, clears values explicitly, steps between comment drafts and checks the inclusive last day of an all-day event.
