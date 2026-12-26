### CLI tests failed when the runner's disk stalled

- **What happened:** Commands that replace a config file took up to 30 times as long in one `unit` job. One ran into the 5-second limit, and the late cleanup of that test then deleted the folder of the next test.
- **Root cause:** The tests' temporary folders were on the runner's disk. ext4 writes a new file out when it is renamed over an old one, so `rename` waits for a busy disk. The cleanup read its shared list of folders only after it had waited for the slow process.
- **Error class:** A test's time limit that depends on the machine's disk, and a cleanup that takes what a shared list holds when it gets there.
- **Guard:** The `unit` job runs the tests with `TMPDIR` in memory. `apps/cloud/cli/src/cleanups.test.ts` fails when a late cleanup reaches what was registered meanwhile.
