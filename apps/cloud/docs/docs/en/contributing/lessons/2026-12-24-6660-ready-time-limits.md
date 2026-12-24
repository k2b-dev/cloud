### A page test failed on a busy runner because of a fixed time limit

- **What happened:** The Venue test "1,000 venues are ready in time, 50 to a page" needed 1,508 ms in WebKit against a limit of 1,500 ms and turned the gate of an unrelated change red (#6660). Ten other page tests in Accounts, Pulse, Gateway operations and Spaces had the same kind of limit.
- **Root cause:** The time from opening the page to its first rows depends on the browser engine and on what else the runner does. The same Venue page, with 687 elements each time, took from 788 to 1,508 ms in CI and up to 4.9 s on a busy test machine.
- **Error class:** A performance guard treats shared-runner variation as a product regression.
- **Guard:** The tests log the time and limit the number of elements, which is the same on every machine and engine. Venue fails at 11,137 elements when its page draws all 1,000 entries. No repository rule yet. A rule could reject a measured time compared with a fixed number in browser tests, but a few tests need theirs: in the tree of 10,000 rows, for example, only the time shows a slow key press.
