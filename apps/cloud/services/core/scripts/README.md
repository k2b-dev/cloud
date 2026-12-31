# Core scripts

- `build-extras.ts` — build hook invoked by `packages/cloud/scripts/build.ts` (needs `WORKSPACE_ROOT`, `DIST_DIR`); copies global CSS, fonts and icon assets into the dist.
- `dev-extras.ts` — dev-mode counterpart invoked by `packages/cloud/scripts/preload.ts` (needs `PUBLIC_DIR`).
- `font-assets.ts` — builds the font assets (Onest, Geist Mono, Plex Sans Condensed); imported by the extras scripts and the docs site.
- `tabler-assets.ts` — builds the Tabler icon font assets; imported by the extras scripts.
- `sync-dev-smoke.ts` — HTTP acceptance smoke for sync admin routes, run inside the dev Compose stack: `docker exec app-core bun apps/cloud/services/core/scripts/sync-dev-smoke.ts`
- `repair-jsonb-containers.ts` — repairs JSONB container columns on a database: `bun apps/cloud/services/core/scripts/repair-jsonb-containers.ts --help`
- `count-service-accounts.ts` — counts service accounts and API keys, and lists the valid keys of people, of the organization and of the metrics that end when Cloud changes to one account model. It only reads. Its output names people and is only for administrators. It imports nothing from the workspace, so it also runs in the Core container of an older version: `docker compose exec -T app-core bun run - < apps/cloud/services/core/scripts/count-service-accounts.ts`. More: `bun apps/cloud/services/core/scripts/count-service-accounts.ts --help`
