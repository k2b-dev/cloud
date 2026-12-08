### Check each entry result before updating a mirror

- **What happened:** Host-group changes now report directory entry rejections and let repeated changes complete successfully.
- **Root cause:** The host-group adapter checked the request-level error but ignored `failed.member.host` in the mutation result before updating its mirror.
- **Error class:** A partially successful response is treated as a successful result for every requested entry.
- **Guard:** `group-results.integration.test.ts` checks rejected additions and removals, empty failure lists, mirror repair on repeated changes and request-level error statuses.
