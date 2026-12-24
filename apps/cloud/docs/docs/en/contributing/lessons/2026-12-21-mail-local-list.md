### Keep local Mail lists tied to a live mailbox

- **What happened:** Switching folders checked the transport binding for each local list. Removing those checks exposed stale rows when a mailbox was deleted during the same request.
- **Root cause:** The transport lookup also checked that the mailbox still existed. A grant shared across the page could outlive that check.
- **Error class:** Stale authorization after resource deletion.
- **Guard:** An integration test reads folders, conversations, image references, and saved views before and after deletion with the same request context. The large mailbox test counts SQL statements and rejects transport lookups on a folder switch.
