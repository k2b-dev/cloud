---
title: Build an app with service accounts
navTitle: Notice boards example
section: Frontend
order: 838
description: Run a small standalone application whose objects have service accounts and API keys.
tags: [example, service-accounts, api-keys]
updated: 2026-12-30
---

# Build an app with service accounts

The [notice boards example](https://github.com/k2b-dev/cloud/tree/main/packages/cloud/examples/service-accounts)
is a small application with everything that service accounts need. A person creates a
board with one notice. A program with an API key of the board changes that notice. The
example uses only public imports of Cloud, and you can copy it into a repository of its own.

Read [Resource API keys](/en/docs/identity/resource-api-keys) for the rules. The README of
the example explains how to install, configure and build it.

## Try it

Open `/app/notice-boards` as a signed-in person.

1. Create a board. You manage it, and it already has the account "Board helper", which the
   application keeps itself.
2. In the section "Service accounts", create an account with the level **Edit** and copy
   its key.
3. Change the notice as this account:

   ```bash
   curl -X PUT "https://cloud.example.org/api/notice-boards/boards/<board>/notice" \
     -H "Authorization: Bearer $BOARD_KEY" -H "Content-Type: application/json" \
     -d '{"notice":"The office opens at 9."}'
   ```

4. Load the page again. The notice names the account as its author, and the section shows
   when the key was last used.
5. Try the key at another board. The answer is `404`.
6. Delete the board. The key stops working at once.

`cld service-accounts ls notice-boards.board <board>` shows the same accounts on the
command line. It needs a sign-in with the scope `admin`, which `cld login` does not ask for
by itself:

```bash
cld login --server https://cloud.example.org \
  --scope 'openid profile email offline_access read write admin'
```

## Find each part

| File | What it does |
| --- | --- |
| `src/config.ts` | Declares the application. The first prefix in `routes` carries the routes for service accounts |
| `src/boards.ts` | Holds one table of boards and one of grants, the level that somebody has at a board and that their sign-in allows, the `serviceAccounts` declaration, the account that the application keeps, and the deletion with `resourceEnded()`, which leaves no account and no grant behind |
| `src/api.ts` | The routes that people and programs share |
| `src/BoardScreen.island.tsx` | The page of a board with `<ServiceAccounts type="notice-boards.board" id={id} />` |
| `test/accounts.integration.test.ts` | Proves that a key reaches exactly one board with its level, and that every account ends with its board |

The tests run in the Cloud checkout, and the README has the command. Write the last one
for your application too: Cloud cannot notice when an application forgets to end the
accounts of a deleted object.
