### Code page discovery must validate the same stored evidence

- **What happened:** Managed overview could advertise pages that owner navigation hid for the same active Code.
- **Root cause:** Overview validated only stored entrypoints while owner navigation validated the complete checked manifest, including policy classifications.
- **Error class:** Validation drift between projections of the same stored evidence.
- **Guard:** Both paths use `describeStoredCodePages`; unit and integration tests reject missing classifications, unknown fields and unsupported versions, while preserving the overview's two-statement SQL budget.
