# Notice boards, an example with service accounts

A person creates a notice board. Programs change its notice with an API key that works
for this one board. The example shows how an application offers
[service accounts](https://github.com/k2b-dev/cloud/blob/main/apps/cloud/docs/docs/en/identity/resource-api-keys.md)
for its objects:

- the declaration `serviceAccounts` at the type `board` in `src/boards.ts`
- the section "Service accounts" on the page in `src/BoardScreen.island.tsx`
- one account that the application keeps itself, the "Board helper"
- `resourceEnded()` in the transaction that deletes a board

You write no route for accounts or keys. Cloud adds them, and `cld service-accounts`
works for the boards as well.

## Prepare the application

Copy this directory into a repository of its own. It needs Bun and a Cloud installation
with the same version of `@k2b/cloud` as in `package.json`.

**This source belongs to an unreleased version of Cloud.** `package.json` names the next
release. Until it is published, install a package archive of this checkout:

```sh
bun install
bun add /absolute/path/to/k2b-cloud-package.tgz
bun run typecheck
```

Outside this checkout, remove `paths` from `tsconfig.json`. They only point to the source
of Cloud beside this directory.

Connect the service to the PostgreSQL, Valkey and NATS of the installation with its
`DATABASE_URL`, `REDIS_URL`, `NATS_SERVERS`, `SYNC_NAMESPACE`, `SYNC_REPLICAS` and
`APP_SECRET`. Core must have finished its setup first. Pass secrets through the
environment.

Set `baseUrl` in `src/config.ts` to the address where the gateway reaches this service.
The example uses `http://notice-boards:3000` on the private network. Do not make this port
public.

## Run or build

```sh
bun run dev
```

```sh
bun run build
bun run start
```

At its first start the application creates the schema `notice_boards`. Open
`/app/notice-boards` through the gateway.

## Use a key

Create a board, then an account with the level **Edit**, and copy its key:

```sh
curl -X PUT "https://cloud.example.org/api/notice-boards/boards/<board>/notice" \
  -H "Authorization: Bearer $BOARD_KEY" -H "Content-Type: application/json" \
  -d '{"notice":"The office opens at 9."}'
```

At another board the same key gets `404`, and with the level **View** it gets `403`.

## Tests

`test/accounts.integration.test.ts` checks the routes and `cld`,
`test/flow.integration.test.ts` goes through the pages in a browser. Both need the test
servers of the Cloud checkout:

```sh
bun run test --integration packages/cloud/examples/service-accounts/test/accounts.integration.test.ts
```
