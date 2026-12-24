### Verification left missing or oversized mail files available for reuse

- **What happened:** A verification run stopped on a missing or oversized object, yet a new attachment could still reuse the broken reference.
- **Root cause:** Both the missing key and the stream's byte limit stopped the read before the final size and content checks. The transfer treated both as temporary storage failures.
- **Error class:** A failed read bypasses the integrity check.
- **Guard:** `blob-transfer.integration.test.ts` removes one object and tests three changes to its contents. Each case must block both reads and reuse until verification succeeds after repair. A lower installation limit alone must leave a file of the expected size available.
