### A suite owns the authority its credentials require

- **What happened:** The Grids rule HTTP test passed alone but failed certification with 401 during the real OAuth fixture's initial authentication probe.
- **Root cause:** An earlier file imported the identity preload and stopped its listener in its own cleanup. Reimporting the cached module did not create an authority for the later rule suite.
- **Error class:** A shared test process retains configuration for a dependency whose owning suite has ended.
- **Guard:** The rule HTTP test now owns a real identity listener until all requests finish and restores the previous origins and runtime configuration afterward. Verification runs the preceding admin OAuth suite and the rule suite together, preserving real signature and scope checks.
