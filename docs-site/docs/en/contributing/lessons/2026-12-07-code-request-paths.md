### Code handlers and route selection need the same path spelling

- **What happened:** Code route selection, middleware and request helpers used different spellings of the same request path.
- **Root cause:** Static route matching decoded segments while request helpers read the encoded URL pathname. Existing versions also carried immutable SDK implementations.
- **Error class:** Inconsistent path normalization across dispatch boundaries.
- **Guard:** Route tests require exact static segments and unchanged decoded parameters. Hosting tests cover current and earlier SDK request helpers, path-based checks, parameter data, query preservation and refusal before dispatch. Hosting normalizes parameter spellings before invoking any version.
