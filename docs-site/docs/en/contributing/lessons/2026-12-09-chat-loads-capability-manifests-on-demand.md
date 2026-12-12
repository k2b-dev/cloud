### Chat loads the capability manifest schemas only with the first catalog

- **What happened:** Every field added to the capability manifest grew the Chat page and the Chat panel, although Chat
  only calls capabilities and shows their results. A manifest field of #6139 cost 53 bytes on each and needed a budget
  line in a chain of five pull requests on that same line.
- **Root cause:** `contracts/capabilities.ts` held the call, result and resource contracts and the manifest schemas in
  one module. Chat imported a resource reference schema and a reader lookup from it, and Zod's top-level schemas cannot
  be tree-shaken, so the browser received the whole module, including the outgoing mail permissions it imports. A first
  fix loaded the manifest module on demand through `import("../contracts/capabilities")`; that import needs the whole
  namespace, including the `export *` of the light module, so Bun kept every light export in the static chunk (#3504).
- **Error class:** A contract module that serves both the server and the browser grows the browser with each server-side
  field, and a dynamic import of a module that re-exports others keeps all of them.
- **Guard:** The browser contracts live in `contracts/capability-calls.ts`, which `contracts/capabilities.ts`
  re-exports. `listCapabilityCatalog` loads `capabilities/catalog-schema.ts`, which exports only the catalog schema,
  alongside its request. `packages/chat/src/frontend/ChatWorkspace.bundle.test.ts` fails when
  `contracts/capabilities.ts` enters the initial JavaScript of a Chat island, and its budget gives back the 16,820 bytes.
