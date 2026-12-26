### One slow answer from the registry ended the start of an app

- **What happened:** During updates, and once on a fresh installation, apps ended with `TimeoutError: timeout` or `Registry write timed out after 10000ms`, and Docker had to start them again ([#4378](https://github.com/k2b-dev/cloud/issues/4378), [#6782](https://github.com/k2b-dev/cloud/issues/6782)).
- **Root cause:** `app.start()` waited patiently for NATS to connect. After that, it made each registry request of the start exactly once: the first read of the registered apps, the instance key, the declared streams, and the app's own entries. A NATS request gives up after 5 seconds, and that error went up to the top of the process. The running app was not affected, because its watch and its heartbeat repeat.
- **Error class:** A start waits for a dependency to connect, but not for its later answers.
- **Guard:** Every registry step of the start goes through `createRegistryStartup`, which holds the shared limit, the pauses and the log line. `registry-stall.integration.test.ts` starts a real app behind a NATS connection that hangs at the first read, at the registration, and while the app runs.
