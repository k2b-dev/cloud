### Destructive migration fixtures need their own database

- **What happened:** A later migration replay failed because administrator compatibility functions already existed.
- **Root cause:** A settings cache test dropped the shared settings schema, removing other migrations' receipts while leaving their installed objects in place.
- **Error class:** A fixture resets shared state outside the boundary it tests.
- **Guard:** `settings.cache.integration.test.ts` uses a private fresh database. Running it with `integration-migrations.test.ts` verifies that later production setup still sees its migration receipts.
