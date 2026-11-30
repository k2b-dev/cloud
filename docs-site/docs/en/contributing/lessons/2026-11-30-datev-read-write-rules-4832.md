### DATEV readers rejected usable third-party exports

- **What happened:** Populated master-data header period dates discarded every row. English account labels were also omitted, although DATEV documents English language IDs.
- **Root cause:** Readers reused authoring restrictions: periods had to be empty, and account-label language IDs had to match the German-only writer.
- **Error class:** Applying write restrictions to readable input whose values can be preserved or ignored safely.
- **Guard:** The offline regression tests in `packages/stdlib/src/finance/datev-master.test.ts` retain all rows with one diagnostic for populated period dates and preserve both documented English language IDs. Separate assertions keep writer restrictions intact.
