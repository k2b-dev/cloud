### Credential checks need coverage across application boundaries

- **What happened:** Notebook and Grids previews, Core Code reads and the redirect to an application's access settings returned 403 or 404 for eligible callers.
- **Root cause:** Some reads checked the credential against the writer or manager grant needed to qualify for the read. Other checks used the wrong application for a prefixed scope. The merge check selected edited packages and missed callers in Assistant, Notebooks and the routing tests at the workspace root.
- **Error class:** Incomplete consumer coverage after a shared authorization change.
- **Guard:** When a credential check changes, follow its callers across packages. Run unit and integration suites for the consumers, including Assistant, Notebooks, Gateway and Core, plus the workspace broker tests and Grids certification. Pair each allowed preview or redirect with a denied mutation or a credential for another app.
