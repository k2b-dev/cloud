### Keep generated assets out of the documentation build inputs

- **What happened:** The production type check failed after a local island build. Bun had copied a PDF engine source file into the output directory without its sibling imports.
- **Root cause:** The production project replaced the inherited exclusion list when it excluded tests. TypeScript picked up the generated copy on its next run.
- **Error class:** A second build treats generated output as source.
- **Guard:** `docs-site/scripts/build-inputs.test.ts` applies both project configurations to a directory with source and generated TypeScript and checks which files the compiler selects.
