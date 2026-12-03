### Independent browser comparisons need independent deadlines

- **What happened:** The Notebooks host-width regression timed out in WebKit on an unrelated change; teardown then closed a page while its second document was loading.
- **Root cause:** Four independent width comparisons opened four pages and loaded eight documents inside one five-second test. Twenty serial WebKit passes measured a 4,865 ms p95 for the combined test, leaving almost no margin; setup for one comparison had a 1,260 ms p95 across 80 pages.
- **Error class:** Independent browser cases share one step-sized test deadline.
- **Guard:** Each width pair is now a named test with its own unchanged five-second budget. Both geometry reads await the visible reading column, and the timing comment records the measurement behind the split. The same assertions still catch viewport queries incorrectly replacing host-container queries.
