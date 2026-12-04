### A batch budget must measure the whole advertised batch

- **What happened:** The JMAP account-job budget claimed to cover seven arrivals, but its shared fixture allowed only three objects per page. The remaining page reserved the account lease, so the subsequent busy-turn measurement could not acquire its holder.
- **Root cause:** A three-object paging fixture was reused for a single-turn seven-message measurement without asserting how much work the turn completed.
- **Error class:** A cost assertion measures only part of the work named by its budget.
- **Guard:** The budget fixture permits all seven objects and asserts seven imports with no remaining page before comparing measured SQL counts. Other cases retain the smaller page to cover continuations. A separate lifecycle guard compares the same Mail read with and without an idle account worker, requiring identical SQL and no account access or provider requests.
