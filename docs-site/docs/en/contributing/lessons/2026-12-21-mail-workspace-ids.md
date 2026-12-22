### Resolve Mail workspace IDs once per request

- **What happened:** A folder switch looked up the mailbox twice and repeated three sets of public ID lookups.
- **Root cause:** Wildcard middleware on a mounted router also covered later routes. Row IDs and references to those rows went through separate queries.
- **Error class:** Duplicate work across composed request handlers.
- **Guard:** Test the mounted API, count actual lookups by table and direction, and check that the response keeps technical IDs separate. Keep the tests that compare unreadable and unknown mailboxes on every route.
