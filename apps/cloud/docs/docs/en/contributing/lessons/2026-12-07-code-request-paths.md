### Code handlers and route selection need the same path spelling

- **What happened:** Code route selection, middleware and request helpers used different spellings of the same request path.
- **Root cause:** Static route matching decoded segments while request helpers read the encoded URL pathname. Hosting also removed a raw URL prefix using a decoded identifier's length. Existing versions carried immutable SDK implementations.
- **Error class:** Inconsistent path normalization across dispatch boundaries.
- **Guard:** Route tests require a leading slash, exact static segments and unchanged decoded parameters. Hosting tests cover current and earlier SDK request helpers, encoded Code IDs, root and trailing-slash paths, path-based checks, parameter data, query preservation and refusal before dispatch. Hosting removes the raw Code ID segment and normalizes parameter spellings before invoking any version.
