### Grids omitted pages on fast table loads

- **What happened:** The same account could see a Code page in Automations and lose it on a table.
- **Root cause:** The table discarded a permission-checked page list after the optional attention dot’s 50 ms grace period, ahead of Core’s request timeout.
- **Error class:** Required navigation data treated as optional decoration.
- **Guard:** The Grids navigation test delays the list past that grace period and checks that one Core request supplies all the same authorized destinations.
