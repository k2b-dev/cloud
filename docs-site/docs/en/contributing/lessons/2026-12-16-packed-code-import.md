### A fresh Cloud installation could not import the Code entry

- **What happened:** A standalone application could not import `@k2b/cloud/code`. Bun failed to resolve `ibantools`, and TypeScript also reported missing modules for XML and PDF support.
- **Root cause:** The SDK generator imports the finance entry of `@k2b/stdlib`. That entry loads `ibantools` and `saxes`. TypeScript follows the invoice reader’s dynamic import to `pdf-lib` even when the application never reads a PDF. Other workspace packages supplied all three optional peers.
- **Error class:** A workspace hides missing dependencies of a published entry point.
- **Guard:** The packed consumer checks the types and calls `codeRouteHref` from the installed Code entry outside the workspace. Cloud declares all three dependencies.
