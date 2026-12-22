### OAuth listed client operations at the API root

- **What happened:** The API reference and downloaded contract pointed readers to `/api/oauth` for the client list. The handler lives at `/api/oauth/admin/clients`.
- **Root cause:** Only the HTTP server mounted the client router at `/admin/clients`. The OpenAPI generator received the inner router.
- **Error class:** A nested route loses its prefix when the runtime and contract assemble paths separately.
- **Guard:** The server and exporter share the mounted router. `reference.browser.test.ts` checks the full list and detail paths in the generated catalog.
