### Confirmation reads must preserve the interaction already on screen

- **What happened:** A read after saving or at a quiet-time boundary replaced useful rows with placeholders, closing menus and losing keyboard focus. Loading another page also hid rows that had already loaded, and empty results became a guessed number of loading rows.
- **Root cause:** The UI treated every active query as a replacement result, without distinguishing confirmation reads, changed sources and appended pages.
- **Error class:** Async presentation loses the user's current result and interaction.
- **Guard:** Core browser tests retain DOM identity and keyboard focus during quiet refreshes, keep an empty filtered result visible and assert that load-more placeholders follow existing rows. Loading rows use known result counts; shared List/Row, Prose, Table append and SkillDiff shape gaps remain tracked by #5101 and #5096.
