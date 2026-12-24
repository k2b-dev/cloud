### Base trash needs direct engine guard coverage

- **What happened:** The engine's base-trash marker had no shared regression for malformed deletion identities or writes to retired generations.
- **Root cause:** Service coverage did not directly exercise these two rejection paths at the engine boundary.
- **Error class:** A lifecycle guard exists without a regression at its owning boundary.
- **Guard:** The shared trash suite checks typed `GridsDbError` refusals for invalid UUIDs and retired generations on SQLite and rsql. It also checks that neither refusal leaves a trash marker, that the retired write leaves the actor context clear, and that record values remain unchanged.
