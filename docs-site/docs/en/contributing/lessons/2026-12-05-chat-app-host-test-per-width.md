### A browser test that loads the whole sheet once per case ran close to its limit in WebKit

- **What happened:** The Chat test that compares its chrome beside a panel with a window as wide as its host checked four widths in one test. In WebKit it took about 4.5 s against the default limit of 5 s, and on CI it crossed that limit once, in a pull request that did not change Chat.
- **Root cause:** Each width loads the compiled Cloud and Chat sheet twice with `page.setContent`, and WebKit parses the whole sheet again for each load. Four widths summed eight parses under one default timeout, so the margin shrank as the sheet grew.
- **Error class:** A browser test whose cases each pay a fixed cost add those costs up under one limit, which no single case needs.
- **Guard:** The test is now one test per width (`test.each`), each with the default limit for its own two page loads. The convention is to give each case of a browser test that loads the full sheet a test of its own, not to raise the timeout.
