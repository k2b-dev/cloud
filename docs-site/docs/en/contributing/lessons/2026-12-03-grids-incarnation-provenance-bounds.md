### Bound imported provenance to the state it describes

- **What happened:** An imported lifetime could reserve future audit IDs for a closed table incarnation. A copied snapshot could also inherit its source's age when writing the destination's stamp failed.
- **Root cause:** Range overlap and existing coverage checks did not bound provenance by the audit head. Snapshot timestamps described no particular storage object.
- **Error class:** Provenance extends beyond the state it describes; inherited metadata is mistaken for evidence about a new object.
- **Guard:** Import rejects lifetime starts beyond the next audit ID and ends at or beyond it, including partial provenance. Destination stamps bind time and object name atomically; import discards source stamps. Native SQLite and rsql suites cover future ranges and interrupted catalog installation. Service tests cover copied/imported stamps, failed stamping, bounded inventory reads and the exact backup guard scope.
