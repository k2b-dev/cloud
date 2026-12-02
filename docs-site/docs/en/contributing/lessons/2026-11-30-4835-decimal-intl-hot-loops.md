### Exact arithmetic must not rebuild Intl metadata for every field

- **What happened:** Decimal money conversion, formatting and parsing constructed Intl formatters on every call, adding tens or hundreds of microseconds per field. Missing `toScaled` options also leaked an engine property-access error.
- **Root cause:** Currency precision and locale metadata were recomputed instead of reused; `toScaled` read `options.scale` without validating the options object.
- **Error class:** Repeated locale setup in numeric hot paths; missing validation at a public argument boundary.
- **Guard:** `number-locale.test.ts` pins constructor, locale-validation and metadata-derivation counts across repeated Money/Decimal calls and checks regeneration after bounded formatter eviction. Decimal boundary tests require explicit module errors for missing options. `benchmarks/decimal.ts` measures warm conversion, formatting and parsing without a wall-clock assertion.
