### Give each CLI authentication flow its own case and own its children

- **What happened:** The client-credentials CLI case exceeded its 5-second deadline during its third subprocess; the killed child later reached an assertion outside the completed test (#5033).
- **Root cause:** One case combined token acquisition, reuse, 401 renewal, three profile displays and logout: seven CLI subprocesses under one deadline. Contrary to the initial suspicion, it never waited for token expiry. After the deadline Bun killed a child, and the still-running test body asserted its failed exit.
- **Error class:** Independent subprocess flows share one test deadline and their cleanup can outlive that test.
- **Guard:** Independent cases retain acquisition/cache, 401 retry, secret masking and logout coverage. Each fixture drains child exit and output before closing its server and releasing configuration. A child-process clock preload fixes token lifetime calculations and exercises expiry at a chosen instant without sleeping. Test deadlines and production code remain unchanged.
