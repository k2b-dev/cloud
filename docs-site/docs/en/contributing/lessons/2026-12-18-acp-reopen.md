### A late editor request could close a reopened thread

- **What happened:** After closing and reopening a thread, the editor could receive `Resource not found` on its next message.
- **Root cause:** A delayed ACP request replaced the new session before checking whether the editor had closed the old one. Its cleanup then removed the replacement.
- **Error class:** A stale asynchronous operation changed a resource whose identifier had been reused.
- **Guard:** `packages/assistant/src/cli/acp.test.ts` holds both `session/load` and `session/resume` across a close and reopen. Each test sends `/web` through the new session after the earlier request finishes.
