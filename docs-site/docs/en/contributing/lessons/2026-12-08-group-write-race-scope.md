### A race check must cover only what the two writes share

- **What happened:** When two administrators changed different FreeIPA groups at the same time, the second change was marked as a directory race. It closed group reads, drive gates and pending delivery until the next full sync.
- **Root cause:** `commitChange` counted any local commit since its read as a race, because it compared one global version counter. Writes to different groups and accounts commute, so most of these races were false. A real overlap, a group deleted while another change nested it, failed on a foreign key instead.
- **Error class:** A conflict check scoped to the whole store instead of the keys the write touches.
- **Guard:** Each local commit stamps the groups and accounts it touches with its version. A commit races only when one of its own groups, related groups or reached accounts carries a newer stamp, or when a related group is gone. `writes.integration.test.ts` runs two administrators' changes concurrently. Different groups keep the gates open. A shared group, a shared account and a deleted nested group request a replacement sync.
