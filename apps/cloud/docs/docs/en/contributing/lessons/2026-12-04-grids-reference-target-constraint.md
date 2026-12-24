### A reference target changes its constraint together with its metadata

- **What happened:** Retargeting a reference updated its schema but left the foreign key on the former table. Valid new references failed, and invalid existing references appeared accepted.
- **Root cause:** The schema planner treated same-type reference edits as metadata changes and did not replace the physical column constraint.
- **Error class:** A schema edit changes a constraint's meaning while retaining the old database constraint.
- **Guard:** The SQLite and rsql schema suites check the new target, absence of the old constraint, preserved IDs and nulls, inbound references, self references, finalisation and rollback when a value fails, including a write after preview. They also pin trash-value refusal before and after preview, missing-target and self-uniqueness previews, and preservation of unrelated indexes. HTTP integration tests pin invalid-value refusals and production Hold checks; field-store tests pin the localized conflict text.
