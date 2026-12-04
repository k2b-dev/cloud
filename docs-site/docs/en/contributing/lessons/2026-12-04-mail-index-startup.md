### Mail startup waited for snapshots while building draft indexes

- **What happened:** An older PostgreSQL snapshot could hold Mail startup for the duration of a concurrent index build; another builder caused repeated startup failures.
- **Root cause:** Migration awaited both optional optimization indexes and F6 concurrent index builds.
- **Error class:** A background optimization delays startup; a correctness constraint is confused with that optimization.
- **Guard:** Real-PostgreSQL startup tests hold an older snapshot, check that migration returns, leave a foreign optional build running with a busy result, and require a valid UNIQUE reply-draft index before F6 returns, even when a completed marker exists beside a non-unique namesake. The concurrent-index-builds rule no longer exempts the room-access or F6 migration files. F6 uses the bounded synchronous migration helper; its existing consolidation and uniqueness integration suite remains the correctness guard.
