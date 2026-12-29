# Files scripts

- `measure-entries.ts` — times of large folders (list, read a whole tree, rename, copy, move to another storage) with generated data, and how long others wait meanwhile. It creates a database of its own on the test server and drops it: `CLOUD_TEST_DATABASE_URL=… bun apps/cloud/services/files/scripts/measure-entries.ts`; `--help` lists the options.

The next two need the test infrastructure of the integration tests (`CLOUD_TEST_*`), and run with `bun test` although they are no tests of the suite:

- `long-downloads.ts` — downloads with the limits of a running Cloud: slow readers, pauses of almost four minutes, a reader who is gone, and an object storage that is slow. `bun --no-env-file test --isolate ./apps/cloud/services/files/scripts/long-downloads.ts` takes about 30 minutes. With `-t` its parts can run beside each other, which takes 12.
- `measure-downloads.ts` — how long 100 MiB take, in one request and in pieces, and the memory of the server while 14 or 56 readers pause: `bun --no-env-file test --isolate ./apps/cloud/services/files/scripts/measure-downloads.ts`.
