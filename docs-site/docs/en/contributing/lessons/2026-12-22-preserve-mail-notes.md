### Keep saved texts when retiring a generator

- **What happened:** An upgrade test lost a manually edited summary and its earlier revisions.
- **Root cause:** The migration treated stored texts and unfinished requests as disposable state of the same generator.
- **Error class:** Removing a feature also removes user data that other features still use.
- **Guard:** The Mail migration test checks saved and cleared summaries, history, ordinary comments, revisions, original timestamps, and a second startup. It also checks that only pending reservations for retired requests are released.
