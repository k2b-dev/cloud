### Admin lists repeated their rows in summary lines and echo groups

- **What happened:** Administration › AI › Model classes led its list with "4 of 4 classes assigned · Off: Live dictation, Decision", which only repeated the rows below it in a second type size. Administration › Storage grouped the default bucket under a head "Default" above its one row "Default", and every other bucket under "Further buckets". Providers and Announcements counted the states their rows already showed.
- **Root cause:** The screens filled the status row and the table's `group` with whatever the data offered, before the hero figure existed, and no rule said that a line above a list must add something the rows do not show.
- **Error class:** A summary or a group head that repeats the rows it stands over instead of adding information.
- **Guard:** `echoGroups` in `packages/core/src/pages/admin/head-rule.test-fixture.ts` fails the AI, Storage and Announcements browser tests when a group's only row is named with the group's own words. The rule against summaries of rows stands in "Do and don't" of the v2 Lists and tables topic (`docs-site/src/ui/topics/lists-and-tables.md`).
