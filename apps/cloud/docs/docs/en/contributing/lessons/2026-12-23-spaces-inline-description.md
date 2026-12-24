### A description could replace another person's edit

- **What happened:** Saving a draft could overwrite a newer description on the same item.
- **Root cause:** The detail sent only the new text. The item update checked the original title under the write lock but had no equivalent check for the description.
- **Error class:** Lost update during concurrent editing.
- **Guard:** The Spaces task mutation route test races two edits from a missing description and requires one success and one conflict. The detail tests check that a refused edit stays available for review and retry.
