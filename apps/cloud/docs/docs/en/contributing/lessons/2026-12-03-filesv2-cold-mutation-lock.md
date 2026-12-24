### Provision lazy infrastructure before request tests

- **What happened:** The Filesv2 sorting test exceeded its five-second budget, then dereferenced an empty base list; later mutation tests also timed out.
- **Root cause:** The first Cloud home creation also created the lazy NATS mutex stream. CI stacks identify that stream creation as the blocked step. Delaying it by 5.1 seconds reproduced the timeout and late empty-list error. Request tests were paying for infrastructure setup inside their own budget.
- **Error class:** Lazy infrastructure setup inside a request test.
- **Guard:** The Files service suite acquires and releases its real mutation lock in its setup hook, with the existing 30-second integration setup budget. Its first test asserts that the mutex resource is ready before any request test runs; request timeouts stay unchanged.
