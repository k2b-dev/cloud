### Links returned to the first version opened

- **What happened:** After selecting another version or comparison, closing Links showed the original version.
- **Root cause:** The return address captured the initial version and the comparison had no address of its own.
- **Error class:** A return link can become stale when an in-place selection changes.
- **Guard:** `VersionsWorkspace.behavior.test.tsx` checks the comparison target in the graph link. `version-history.browser.test.ts` checks that selecting a version updates the return address.
