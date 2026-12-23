### A shared status message pulled another UI entry into the bundle

- **What happened:** A Chat island that uses the original UI entry loaded three modules from the v2 tree.
- **Root cause:** The two entries used the same illustrations, actions and sentences, but the implementations lived inside v2.
- **Error class:** A shared rendering primitive belongs to one of the public entry points that consume it.
- **Guard:** `v2-only.bundle.test.ts` builds an island with the original `Placeholder` and `Illustration` components and rejects v2 modules. The reverse check limits the shared parts in a v2 island.
