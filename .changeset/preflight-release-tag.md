---
"@k2b/cloud-product": patch
---

`bun run release:preflight` accepts the release tag `vX.Y.Z` and compares only the images of Cloud, not those of Postgres or NATS. `.env.prod.example` asks for that release tag. `compose.prod.yml` no longer sets the deprecated `CLOUD_IDENTITY_JWKS_ORIGIN`, and it names the page that describes the services you add yourself.
