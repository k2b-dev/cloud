### A test loaded a component without the compiler and turned later files red

- **What happened:** A nightly run of `@k2b/ui` had 9 failed tests on a commit that the usual CI had passed (#7508). The failed files did everything right.
- **Root cause:** `selection-toolbar.test.ts` loaded a component with JSX without registering the SSR compiler. When no earlier file of the process had registered it, the file stopped with `Export named 'jsxDEV' not found`, and later files of the same process failed too. Which files ran first depended on the machine and the division of the tests, and other test files had the same fault without showing it.
- **Error class:** A test file that works only because an earlier file of the same process set up its compiler, now reached through imports and not through JSX of its own.
- **Guard:** The `test-solid-plugins` rule follows the imports of every test file and reports one that loads JSX before the compiler is registered.
