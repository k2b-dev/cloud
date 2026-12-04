### Check SQL compiler call sites as well as helpers

- **What happened:** File collection still built one linear exclusion per file field after schema predicates had moved to a balanced compiler.
- **Root cause:** The expression-height test covered the helper's output, but could not detect callers assembling their own chains.
- **Error class:** A resource-bound compiler guard covers an abstraction while missing paths that bypass it.
- **Guard:** The grids-sql-expressions repository rule checks engine join call sites for AND, OR and addition separators, including conditional separators and prefixed fragments. Bounded formula arithmetic documents its enforced AST limit and preserves evaluation order. A shared Memory/rsql regression collects unused files with 120 file fields and with no file fields.
