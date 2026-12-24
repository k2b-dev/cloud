### A schema plan must reserve every fixed transaction statement

- **What happened:** A large schema change passed Grids' 97-statement plan limit but exceeded rsql's 100-entry transaction limit and was refused by the server.
- **Root cause:** The plan budget reserved three entries while the writer added five: opening and clearing context, inserting and rechecking the migration, and updating the schema.
- **Error class:** A bounded inner plan omits overhead added by its transaction owner.
- **Guard:** The SQLite and rsql schema suites build a plan at the 95-entry boundary, verify that the complete 100-entry transaction commits, and require a change one entry larger to be refused before backup or writes with its original schema intact.
