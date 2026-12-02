### A draft read back by id stays within its own mailbox

- **What happened:** Some draft reads and changes could use a draft from another mailbox. An idempotent rest recovery could return a draft that had moved since the first request, and a lease refusal could include its holder's name.
- **Root cause:** The access check authorized the requested mailbox, but subsequent queries selected the draft by id alone without checking its mailbox. A stored recovery id could still name a draft after it moved.
- **Error class:** Authorization of a container without containment of the resource.
- **Guard:** Draft queries filter by the requested mailbox, and `requireDraftAccess` documents that callers must enforce containment. `draft-mailbox-containment.integration.test.ts` checks refused reads and writes, unchanged draft rows and attachments, lease responses, recovery retries after their drafts move and receive edits, and calendar attachment refusal before pending human adoption can change a moved draft.
