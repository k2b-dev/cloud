### Static CSS checks must distinguish configuration and quoted text from overrides

- **What happened:** The public CSS check rejected documented host colours and words that resembled token assignments. Comment markers inside quoted text could hide a real spacing override.
- **Root cause:** Regular expressions erased comments before recognizing strings and rejected every library token assignment without preserving the host colour contract.
- **Error class:** A lexical policy check treats data as code or rejects supported configuration.
- **Guard:** `check-css.test.ts` covers host colours, forbidden spacing, quoted selectors and tokens, escapes, real comments and line numbers. `v2-app-layout-css.test.ts` pins parity between Cloud and the public checker.
