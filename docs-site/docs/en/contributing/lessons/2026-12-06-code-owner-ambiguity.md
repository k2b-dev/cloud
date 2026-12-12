### A readable owner name may identify several resources

- **What happened:** Two managed Grids bases named Werkstatt made the empty state's suggested command fail without offering a ready ID command.
- **Root cause:** The UI always used the base name, and the resolver listed raw candidate identities without their CLI command form.
- **Error class:** Treating a human label as a unique resource address.
- **Guard:** Core resolver tests require an ID command for each authorized same-name candidate and safe shell quoting. CLI tests preserve the complete error in text and JSON output without creating Code. Grids render tests require the current base's ID when another visible base has the same name, including case variants.
