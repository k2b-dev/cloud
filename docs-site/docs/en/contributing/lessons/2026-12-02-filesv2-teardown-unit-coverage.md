### A diagnostic guard must be selected by the normal test command

- **What happened:** Review of #5242 found that Filesv2's teardown-diagnostics unit tests were selected by neither its unit command nor its integration command.
- **Root cause:** The unit command selected `src` and one explicit render fixture; `test/teardown-diagnostics.test.ts` lived outside those paths.
- **Error class:** A regression test exists but is absent from the package's executed test inventory.
- **Guard:** The Filesv2 command now names the diagnostic test explicitly, and `scripts/run-tests.test.ts` pins that command alongside its integration-selection coverage.
