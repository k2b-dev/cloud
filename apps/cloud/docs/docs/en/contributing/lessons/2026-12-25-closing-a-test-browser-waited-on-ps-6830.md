### Closing a test browser ran past its hook while every test passed

- **What happened:** A file whose tests all passed failed in its `afterAll` hook with `Cannot inspect browser process group N:` and no reason ([#6830](https://github.com/k2b-dev/cloud/issues/6830)). Bun had ended the hook after 5 seconds and killed the `ps` that the close was running.
- **Root cause:** The close asked `ps` about the browser's process group again and again with `spawnSync`. Each call blocked the test process, and the 2 s budgets for closing and killing did not count that time. A slow process start therefore added to the hook as often as the close asked.
- **Error class:** A bounded wait contains a blocking call whose duration it neither limits nor counts.
- **Guard:** `packages/ui/test/browser.ts` reads `/proc` where it exists and counts the whole close against one deadline, which also ends `ps` elsewhere. `packages/ui/scripts/browser-process.test.ts` fails when inspecting or killing a group starts a process on Linux, and covers a `ps` that does not answer, is missing, or ends by a signal.
