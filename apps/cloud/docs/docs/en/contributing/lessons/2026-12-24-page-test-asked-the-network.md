### A page test asked the real network and hung on a lost DNS packet

- **What happened:** Two tests of the Assistant page timed out after 5 seconds, once each, in pull requests that did not touch the Assistant (#6635). The same tests normally take 60 to 400 ms, and the tests beside them stayed fast.
- **Root cause:** `?code=1` reads the Code of places, the runs and the failures through `codeOverview`, which sends its own `fetch` to Core. The tests replaced only `invokeCapabilityWithDataSchema`. The request went to `cloud.example.test`; the name does not exist, so it failed within 30 ms, and the page treated that as "not available". With a DNS server that never answers, the same tests time out and `/api/code/overview/managed` is the request still open. The resolver waits 5 seconds before it asks again, exactly the test's limit.
- **Error class:** A service that a test does not replace, hidden because the code tolerates its failure.
- **Guard:** `scripts/fixtures/no-network.ts` refuses every request to a foreign host in the Assistant's unit suite and fails the test with the address.
