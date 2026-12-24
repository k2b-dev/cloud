### Published sources did not compile with the next TypeScript

- **What happened:** Applications that use `@k2b/cloud` could not compile with TypeScript 7.1. Two files failed with TS2322.
- **Root cause:** Both files import another source file as text. TypeScript 7.0 types such an import as the module's namespace, 7.1 as a string. The check for the text read a property that the new type does not have.
- **Error class:** The package publishes TypeScript sources, but only the repository's own compiler version checks them.
- **Guard:** The nightly `dependencies` job installs the packed package in a fresh project and compiles it with the newest TypeScript: `check-cloud-packed-consumer.ts --newest-typescript`. It found the second file, which the report did not name.
