### Grids kept the values of deleted columns and gave them to new fields

- **What happened:** The schema change dialog said that a list column and all its values are deleted. The values stayed in every stored row and came back when someone added a column with the same name. A field deleted and added again under its name in one change kept its values too, without a backup.
- **Root cause:** The engine marked a removed list column as destructive but never rewrote the stored lists. The mapping from the screen to the schema counted only the remaining fields as taken, so a new field got the identifier of the deleted one.
- **Error class:** A destructive change is announced and planned, but no step carries it out.
- **Guard:** `schema-change.suite.ts` removes a list column, adds it again and reads the stored rows, on SQLite and on rsql. `schema-map.test.ts` replaces a field and a list column by new ones with the same names in one change.
