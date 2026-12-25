---
"@k2b/cloud-product": minor
---

**Breaking:** The files for running Cloud with Docker Compose are now in `apps/cloud/deploy`. If you run Cloud from a checkout of the repository, move `.env`, `secrets/` and your own Compose files to that folder, and set `COMPOSE_PROJECT_NAME` in this `.env` to the name that `docker compose ls --all` shows. Do this before you start the new release: under another name, Compose starts a second, empty installation. If you run your own copy of the files, copy `compose.prod.yml` and `seccomp.json` from the new folder and place them next to each other. Nothing else changes for you. `bun run release:preflight --project-only` checks the name before the start. All steps, the check and the way back are in [Move to the new deployment folder](https://cloud.k2b.dev/en/docs/operations/deployment-upgrades#move-to-the-new-deployment-folder).
