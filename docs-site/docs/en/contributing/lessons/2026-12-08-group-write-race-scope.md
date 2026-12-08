### A race check must cover only what the two writes share

- **What happened:** When two administrators changed different FreeIPA groups at the same time, the second change was marked as a directory race. It closed group reads, drive gates and pending delivery until the next full sync.
- **Root cause:** `commitChange` counted any local commit since its read as a race, because it compared one global version counter. Writes to different groups and accounts commute, so most of these races were false. A real overlap, a group deleted while another change nested it, failed on a foreign key instead.
- **Error class:** A conflict check scoped to the whole store instead of the keys the write touches.
- **Guard:** Each local commit stamps the groups and accounts it touches with its version. A full sync resets the stamps and records the version it stored at. A commit races only in these cases:
  - one of its own groups, related groups or reached accounts carries a newer stamp;
  - a full sync stored after its read;
  - a related group is gone.

  `writes.integration.test.ts` runs two administrators' changes concurrently. Changes to different groups keep the gates open. These cases each request a replacement sync:
  - a shared group;
  - a shared account, also through nesting;
  - a full sync between the two commits;
  - a deleted nested group.
