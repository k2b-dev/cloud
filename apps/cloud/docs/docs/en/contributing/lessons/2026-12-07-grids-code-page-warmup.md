### Load the tested page before the first browser assertion

- **What happened:** The first Automationen layout test timed out under WebKit on a cold runner.
- **Root cause:** Its test budget included the Code page's first load as well as both viewport assertions.
- **Error class:** First-use page loading consumes a browser assertion's time budget.
- **Guard:** The file's setup hook opens the actual page and waits for its Code table before any test runs. The tests keep their existing budgets and have no retries.
