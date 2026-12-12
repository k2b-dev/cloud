### Separate request budgets from template contents

- **What happened:** Combining two templates that installed Code broke a test expecting no installation work.
- **Root cause:** One test mixed an exhausted request budget with a named template assumed to contain no Code. That template later gained Code while its simulated creation still left time for installation.
- **Error class:** A fixture depends on mutable product contents instead of setting its stated precondition.
- **Guard:** Every available template gets its own exhausted-budget case with a local clock and mocks. A separate base-without-template case retains request budget. Both keep the zero-installation-call assertion.
