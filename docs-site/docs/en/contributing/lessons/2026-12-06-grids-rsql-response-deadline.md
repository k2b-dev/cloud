### A server response deadline expires before the client's operation budget

- **What happened:** Grids certification failed while creating a base with `rsql_unavailable` in #5812. RSQL logged namespace creation as HTTP 201 after 16.254 seconds; the client failed after 16.287 seconds.
- **Root cause:** Certification used RSQL 1.4.0's default 15-second HTTP write deadline despite Grids' existing 30-second statement budget. RSQL remained healthy and created the namespace, but its response could no longer reach the client. A controlled delayed request against RSQL 1.4.0 reproduced `ECONNRESET` with the namespace present under the 15-second write deadline and returned 201 under the 30-second write deadline. The source of the original storage delay remains unconfirmed. Both certification workflows now match `RSQL_STATEMENT_MS`; no client deadline or retry changed.
- **Error class:** A server transport deadline truncates a successful operation within the consumer's supported budget.
- **Guard:** `packages/grids/scripts/rsql-budget.test.ts` checks that the CI and nightly Grids services explicitly allow responses throughout `RSQL_STATEMENT_MS`. Removing either setting fails the test.
