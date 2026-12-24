### Large error catalogs slowed type checking at every factory call

- **What happened:** An application with about 1,700 error keys timed out during type checking after upgrading to `@k2b/stdlib` 0.41.0.
- **Root cause:** Before TypeScript inferred the literal key, it expanded `CatalogMessage` over the entire key union to type each object argument.
- **Error class:** Premature expansion of large unions during generic inference.
- **Guard:** The stdlib `typecheck` script compiles 256 calls against 2,000 keys in `test/error-catalog-scale` and fails above 25,000 instantiations.
