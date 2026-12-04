### Storage protection must survive ordinary configuration changes

- **What happened:** Changing a Grids base quota could silently disable FTS overwriting. Creating a protected base on an older server could also succeed without confirming protection.
- **Root cause:** A full replacement configuration defaulted an omitted security option to false, and provisioning trusted the request instead of the server response.
- **Error class:** A storage invariant is lost across lifecycle operations or capability negotiation.
- **Guard:** Preserve the namespace's current FTS policy when configuration callers omit it, and stop if that read fails. Explicit options still choose true or false. Check the returned protection flag before accepting protected creation or benchmarking a protection mode. Integration tests resize protected and unprotected databases through the released two-argument API; simulated old servers fail with a typed capability error. Completion tests distinguish namespace absence from an unsupported endpoint and retryable busy/timeout failures. Measure whole-table searchable writes with their real audit triggers before changing statement budgets.
