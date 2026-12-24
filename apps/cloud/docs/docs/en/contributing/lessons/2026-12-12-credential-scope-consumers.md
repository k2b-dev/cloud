### Credential checks need coverage across application boundaries

- **What happened:** Core Code reads and the redirect to an application's access settings failed for eligible callers. Several preview tests also used credentials that lacked the required scopes.
- **Root cause:** Checks used the wrong application for a prefixed scope or confused reading ownership with managing access. The merge check selected edited packages and missed callers in Assistant, Notebooks and the routing tests at the workspace root.
- **Error class:** Incomplete consumer coverage after a shared authorization change.
- **Guard:** Follow credential checks across packages. Run unit and integration suites for the consumers, including Assistant, Notebooks, Gateway and Core, plus the workspace broker tests and Grids certification. Check both allowed and denied operations. A preview can require Write when it accepts drafts or opens a database that needs recovery.
