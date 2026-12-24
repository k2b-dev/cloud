### A result type keeps its keys assignable, not wrapped in NoInfer

- **What happened:** With a large error catalog, an error created from a union of catalog keys (`err.notFound({ key })` with `key: "a" | "b"`) no longer type-checked against the known error contract (`ServiceError & { key: keyof ErrorCatalog }`).
- **Root cause:** The factory's result reused the input type `NoInfer<CatalogMessage<K>>`. NoInfer belongs on the input, where it keeps the key from being inferred from context; on the result, TypeScript kept the wrapper around the distributed union and failed the assignment at catalog scale.
- **Error class:** Inference guards leaking from a parameter type into a return type.
- **Guard:** `packages/stdlib/test/error-catalog-scale/check.ts` assigns a union-key error to the known contract against 2,000 keys, beside the existing instantiation budget, and prints the compiler output when the calls do not type-check.
