### A task's history counted tag changes as changes to its description

- **What happened:** A task without a description showed "Changed description ×5". Four of the five were saved tags.
- **Root cause:** The history stored one entry per save and named only the fields it compared. Tags were not among them, so a tag change joined the hour's entry without a name of its own. A save without any change was counted as well.
- **Error class:** An event is recorded for a call, not for a difference.
- **Guard:** `activity-recording.integration.test.ts` saves an unchanged form, changes tags, goes there and back within the hour, and checks the stored values before and after. Nothing is recorded where nothing differs.
