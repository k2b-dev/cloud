### Storage protection must survive ordinary configuration changes

- **What happened:** Changing a Grids base quota could silently disable FTS overwriting. Creating a protected base on an older server could also succeed without confirming protection.
- **Root cause:** A full replacement configuration defaulted an omitted security option to false, and provisioning trusted the request instead of the server response.
- **Error class:** A storage invariant is lost across lifecycle operations or capability negotiation.
- **Guard:** Require an explicit FTS policy on every configuration call and check the returned protection flag before accepting protected creation. Integration tests resize an indexed database and finish storage cleanup afterward; simulated old servers must fail with a typed capability error. Completion tests distinguish absent targets from retryable busy/timeout failures and preserve protection refusals. Measure whole-table searchable writes with their real audit triggers before changing statement budgets.
