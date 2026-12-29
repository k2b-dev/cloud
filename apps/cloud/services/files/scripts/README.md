# Files scripts

- `measure-entries.ts` — times of large folders (list, read a whole tree, rename, copy, move to another storage) with generated data, and how long others wait meanwhile. It creates a database of its own on the test server and drops it: `CLOUD_TEST_DATABASE_URL=… bun apps/cloud/services/files/scripts/measure-entries.ts`; `--help` lists the options.
