### A test counted a machine of another test

- **What happened:** The integration test of the access inventory passed for weeks and failed when refreshed test times put another file before it.
- **Root cause:** The inventory names every active service account in the database. The test compared all rows of its own shortcuts, so an account another test had left behind added ten rows.
- **Error class:** A test that reads a list over the whole shared database and expects only its own fixtures.
- **Guard:** The test keeps only the rows of the accounts it made, the disabled one included. No repository rule can tell such a list from a scoped one.
