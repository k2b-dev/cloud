### A page-wide search found a toast's text twice

- **What happened:** The account test for removing a phone failed in CI with "strict mode violation: getByText('Device removed') resolved to 2 elements", on a pull request that did not touch accounts.
- **Root cause:** A toast's text also goes to the announcer for screen readers, a moment later. The test searched the whole page, so it passed only while it looked before the announcement.
- **Error class:** A test that looks for a message without saying which of its two places it means.
- **Guard:** The test now looks inside the `Notifications` region. No repository rule: a check cannot tell from the source which text is a toast, because the same call finds ordinary page text.
