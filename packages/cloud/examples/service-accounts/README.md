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
works for the boards as well, after a
[sign-in with the scope `admin`](https://github.com/k2b-dev/cloud/blob/main/apps/cloud/docs/docs/en/frontend/service-accounts-example.md#try-it).

## Prepare the application

**This source belongs to an unreleased version of Cloud.** The published packages do not
have everything that it uses, so build them from this checkout first. You need Bun and a
Cloud installation from the same checkout.

1. In the Cloud checkout, pack the five packages into a new directory:

   ```sh
   bun install
   bun run --cwd packages/ui build
   mkdir "$HOME/cloud-archives"
   for name in stdlib ssr ui editor cloud; do
     (cd "packages/$name" && bun pm pack --destination "$HOME/cloud-archives")
   done
   ```

2. Copy this directory into a repository of its own, without `test/`, which needs the
   checkout. Remove `paths` from `tsconfig.json`. They only point to the source of Cloud
   beside this directory.

3. In the copy, tell Bun to use the archives for these packages everywhere, and install:

   ```sh
   for name in stdlib ssr ui editor cloud; do
     bun pm pkg set "overrides.@k2b/$name=file:$(ls "$HOME/cloud-archives/k2b-$name-"*.tgz)"
   done
   bun install
   bun run typecheck
   ```

After the next release of Cloud, skip the archives: enter the versions of that release in
`package.json` and run `bun install`.

Connect the service to the PostgreSQL, Valkey and NATS of the installation with its
`DATABASE_URL`, `REDIS_URL`, `NATS_SERVERS`, `SYNC_NAMESPACE`, `SYNC_REPLICAS` and
`APP_SECRET`. Core must have finished its setup first. Pass secrets through the
environment.

The service reads Core's public keys at the public address of the Cloud. If it cannot reach
that address, for example from a container beside a Cloud at `http://localhost`, set
`CLOUD_CORE_INTERNAL_ORIGIN` to the private address of Core. Otherwise the pages answer
every signed-in person with `401`.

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

A production process needs a Cloud with an `https` address. If yours has an `http` address,
use `bun run dev`. With `bun run start`, the pages then answer `401` as well.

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
bun run test --integration --filter examples/service-accounts/test
```
