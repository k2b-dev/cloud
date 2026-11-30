### The check runner's help waited for the shared heavy-run slot and looked like a full run

- **What happened:** `bun scripts/check.ts --help` printed "Waiting for another check or test run on this machine to finish" and
  then sat in the slot like a full check. An agent took it for a full run on the shared VM and stopped it. `-h` never showed the
  usage: after the wait it failed as an unknown rule.
- **Root cause:** `scripts/check.ts` called `runUnderHeavyLock()` before `main()` read its arguments, so every invocation took
  the lock, including the help that checks nothing. The help test looked for `-h` in the set of `--` flags, which never holds it.
- **Error class:** A command that only reports (help, listing) sharing the entry path of the expensive work it describes, and so
  inheriting that work's locks and waits.
- **Guard:** `scripts/check.test.ts` holds the heavy-run slot with `flock` in a private temp directory and checks that `--help`
  and `-h` print the usage, exit 0, and never wait.
