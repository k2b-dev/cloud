### A package-owned integration list silently omitted seven suites

- **What happened:** Gateway Ops' integration command selected five of twelve gated files, omitting widget timing and six other suites. Shared discovery exposed missing Sync setup, a cluster-only replica count and an incomplete settings-API database fixture.
- **Root cause:** A package-owned command replaced shared gate discovery with named files. The widget timing file already used the shared infrastructure gate but was absent from that command.
- **Error class:** A second hand-maintained test inventory silently loses coverage when new files appear.
- **Guard:** Gateway Ops uses shared gate discovery. A root orchestration regression compares its suites against every discovered gated file and includes widget timing. The existing `integration-discovery` rule now rejects named integration test files in root and workspace scripts; focused fixtures cover the omitted-file pattern and allow discovery commands.
