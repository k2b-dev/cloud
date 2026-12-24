### Separate islands announced outdated progress

- **What happened:** Two islands reported both the start and the end of one short import. A page using both UI entries also created a second pair of live regions.
- **Root cause:** Each bundle kept its own pending update. The two entries looked for different regions on the page.
- **Error class:** A document-wide interaction keeps state in a single copy of a library.
- **Guard:** Browser tests load two bundles, observe new messages in the live regions and check which ones remain. They cover separate priorities, repeated confirmations, a disappearing workspace and a page without a workspace.
