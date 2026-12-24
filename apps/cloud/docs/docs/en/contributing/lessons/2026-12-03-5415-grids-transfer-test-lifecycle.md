### Transfer tests own their background resources

- **What happened:** The Grids quiesce unit test started a real transfer worker without NATS. Certification also tried to bind a second process Sync when the transfer suite started.
- **Root cause:** The lifecycle test omitted the new v2 services from its stubs, and the transfer integration suite ran in the standard phase whose preload already owned Sync.
- **Error class:** Test fixtures disagree about process resource ownership.
- **Guard:** The quiesce test checks transfer start, stop and resume without infrastructure. Phase coverage requires a separate transfer phase without the Sync preload; that phase runs the actual transfer integration tests and their cleanup.
