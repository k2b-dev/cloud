### Keep collection tests within the shared deadline

- **What happened:** A large UI test group ran out of time while a touch test was waiting for a long press. On the operations page, the test for the disabled Next button sometimes saw an enabled button.
- **Root cause:** The UI group grew to 220 files. It ran for 1,205 seconds before cancellation against an estimate of 751 seconds. The operations fixture released its reply after half a second, sometimes before the browser could inspect the pending state.
- **Error class:** A shared deadline or an uncontrolled response can turn a passing interaction into a timing failure.
- **Guard:** The unit runner checks that the two groups cover every file exactly once and fit the unchanged shard budget. Refresh their initial estimates from completed runs. The operations test holds the response until it has checked the busy pager, then checks that Next is enabled again.
