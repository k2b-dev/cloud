### A delivered Mail file could be previewed but could not send the real draft

- **What happened:** Assistant could present a `.eml` preview without giving the person a path to edit and send the real Mail draft.
- **Root cause:** File presentation carried bytes, while draft identity, authorization, review and delivery belonged to Mail. Importing the file would create a second object and lose that ownership.
- **Error class:** A cross-application result lost the identity and provider-owned interaction of its resource.
- **Guard:** `present-resources.test.ts` roundtrips two independent providers and rejects stale or forbidden references. Mail's capability integration checks the real draft and revision. Frame-host behavior tests isolate two owners and reject stale windows or late disposal calls. Resource browser tests check fresh reads, reload, access loss and unfinished-work vetoes; Mail's panel browser tests exercise the existing composer review, send and undo path from an Assistant result.
