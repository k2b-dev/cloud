### Keep canonical money validation separate from localized editing

- **What happened:** An invalid canonical EUR value of 12.345 could be reinterpreted as 12345.00. Some formatted locales failed their own parser, and native reset restored the display without restoring the submitted amount.
- **Root cause:** Formatting failure fell back to editable text, currency formatting was combined with decimal parsing while removing directional marks, and the internal draft did not participate in form reset.
- **Error class:** A formatted control loses the origin and lifecycle of its value, allowing display, validation and submission to disagree.
- **Guard:** Money tests round-trip eight locales with exact boundary amounts. Hydration tests cover invalid initial values and prop updates, affected decimal locales and negative amounts, and native reset of valid and invalid edits without an extra commit.
