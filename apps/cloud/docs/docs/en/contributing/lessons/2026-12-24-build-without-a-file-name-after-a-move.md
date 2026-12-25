### A build that names no file is not found when the file moves

- **What happened:** The deployment files moved from the top folder to `apps/cloud`. The nightly browser smoke and the scale test still ran `docker build .` and found no Dockerfile. The checks of the pull request were green.
- **Root cause:** `docker build .` takes `Dockerfile` in the top folder without naming it. A search for the old path does not find such a call, and both run only at night.
- **Error class:** A caller that depends on a default file name and breaks when the file moves.
- **Guard:** The `ci-image-builds` rule fails when a `docker build` in a workflow reads a Dockerfile that does not exist. The scale test takes the path from the list of release images in `scripts/workspace.ts`. Run the nightly workflow on the branch before such a move lands.
