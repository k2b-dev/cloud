### Preserve supported files when generated schema changes

- **What happened:** Review of a new audit guard found that the transfer validator would reject exports carrying the original guard.
- **Root cause:** The validator accepted only current generated SQL, while existing bases and downloaded exports retained the original exact definition.
- **Error class:** A generated-schema allowlist loses a supported persisted format during an upgrade.
- **Guard:** `transfer-file.test.ts` checks current, original and modified original guards. The real rsql export/import integration case starts with the original guard and verifies the rebuilt result.
