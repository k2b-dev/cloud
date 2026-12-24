### Build tree-diff fixtures without porcelain commits

- **What happened:** The moved-file workspace-selection regression exceeded the default 5-second deadline in CI run 46823788971. Its first `git commit` was still running when the test runner killed the child. Five nearby passing runs took only 21.51–34.13 milliseconds.
- **Root cause:** `affected-workspaces.test.ts` built two trees with a working tree, index and six setup Git commands, including two porcelain commits, although the assertion only needs a tree diff. The log identifies the first commit as the stalled step; it does not establish why that child stalled.
- **Error class:** A fixture exercises unrelated process and commit machinery inside the deadline of a tree-diff regression.
- **Guard:** Import both trees with fixed identities and timestamps into a bare, template-free repository using one `git fast-import`. A rename-detection control proves the fixture is a rename; the unchanged CI diff command must still report both old and new paths and select all affected workspaces. Child failures now name the command, exit code and signal. The default deadline remains unchanged.
