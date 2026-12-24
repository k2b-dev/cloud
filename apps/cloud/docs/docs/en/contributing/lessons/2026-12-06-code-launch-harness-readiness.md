### Code Launch assertions ran before the harness mounted

- **What happened:** Code Launch browser scenes intermittently failed with `Expected one Code page in the harness, found 0` on a loaded runner.
- **Root cause:** The test treated document load, font readiness, and settled layout as proof that the harness had rendered. Holding module evaluation beyond those events reproduced the empty page; delaying mount by 300 ms reproduced the exact error in both reported scenes.
- **Error class:** Browser assertions before application readiness.
- **Guard:** The harness publishes readiness after render returns, and every scene waits for it before measuring layout and checking the exact page count. The browser regression holds module evaluation beyond document load and layout settling, then releases it and requires one mounted page. The duplicate-page guard remains strict.
