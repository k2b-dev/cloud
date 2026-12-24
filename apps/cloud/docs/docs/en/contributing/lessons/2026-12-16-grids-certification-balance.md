### One Grids job held up the gate

- **What happened:** The third Grids job finished last in 11 of 18 successful gate runs.
- **Root cause:** CI distributed six phases evenly by count. One phase contained 112 of 118 files, including all 24 browser files and the long database tests.
- **Error class:** A parallel test plan can leave most of the work on a single runner.
- **Guard:** `verification-phases.test.ts` checks that the three jobs cover each file once and both jobs outside the main database phase run browser tests.
