### Append at the current end of the file

- **What happened:** Two local steps could both complete successfully while one appended text overwrote the other.
- **Root cause:** Both writers checked the same file size, then wrote at that saved offset. The review check could not protect the gap before writing.
- **Error class:** A checked file offset becomes stale before a concurrent write.
- **Guard:** `packages/assistant/src/cli/local-tools.test.ts` pauses two real processes after their descriptor checks and requires both appends to survive. A second guard preserves rejection of edits made during permission review.
