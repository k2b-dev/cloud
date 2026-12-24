### Server result failures must not restart client pagination

- **What happened:** An unreturnable managed overview row would report invalid input, inviting a client to restart the same read indefinitely.
- **Root cause:** The response budget guard classified oversized stored metadata as `BAD_INPUT` even though changing the request could not repair it.
- **Error class:** Server result failures misclassified as client input errors.
- **Guard:** `overview.test.ts` exercises a single oversized row; `overview.integration.test.ts` verifies the result error maps to HTTP 500 with safe wording. Existing SQL meters retain the candidate statement budget.
