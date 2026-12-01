### A shared settings section offers no anchor for a jump target

- **What happened:** The v2 `ResourceApiKeys` from `@k2b/cloud/access/v2` took no `id`. An app that moved its API keys into a new settings tab could not let an old address such as `?tab=api-keys` scroll to them.
- **Root cause:** The component forwarded only its title, copy and keys to the v2 `Section`, although `Section` already accepts an `id` for links to it.
- **Error class:** A shared component that wraps an anchorable primitive drops the primitive's anchor, so consumers cannot link to it.
- **Guard:** `ResourceApiKeysV2.render.test.tsx` renders the component with and without `id` and checks that the outer section carries exactly the given id, or none.
