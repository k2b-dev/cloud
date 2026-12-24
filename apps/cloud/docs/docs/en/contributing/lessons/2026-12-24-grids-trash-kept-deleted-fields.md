### Deleted fields came back from the Grids trash

- **What happened:** A field was deleted while a draft lay in the trash. A new field got the same name, and the restored draft filled it with the old value. A deleted list column did the same.
- **Root cause:** A schema change removed the values from the table. The trash holds each draft as one JSON document, and no step of the change touched it.
- **Error class:** A destructive change reaches the live copy of the data but not the second one.
- **Guard:** `schema-change.suite.ts` deletes a field, a file field and a list column while a draft is in the trash, reads the saved draft and its file references, and restores it into fields of the same names, on SQLite and on rsql.
