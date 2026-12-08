### A fail-closed contract needs its production binding in the same change

- **What happened:** Destructive schema changes require a preservation guard, while the full base and backup destruction guard is not ready to install.
- **Root cause:** One callback for schema protection and physical destruction would either break ordinary field removal or activate incomplete backup restrictions.
- **Error class:** A correct guard contract loses existing behavior when its production binding is missing or has a broader scope.
- **Guard:** Runtime tests pin the schema binding. HTTP integration tests remove a field without a Hold, refuse removal with base and matching-table Holds, permit an unrelated table Hold, and verify 503 when the schema guard is unbound. The overall purge guard remains separate. SQLite and rsql tests pin one conversion scan and one sample query when applying the locked preview; commit rechecks still run. Fields-store tests distinguish a Hold refusal from a stale schema in German and English.
