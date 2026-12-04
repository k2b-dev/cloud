### Browser fixtures must load each production stylesheet once

- **What happened:** The 100-row trash screen exceeded its 1,500 ms readiness budget in WebKit. A measured run spent 349 ms in a forced style/layout read, compared with 10 ms constructing date formatters.
- **Root cause:** The browser fixture appended the shipped v2 stylesheet after compiling Cloud global.css, which already imports it. Duplicate selectors increased CSS parsing and style work.
- **Error class:** A fixture duplicates a production dependency and attributes its overhead to the feature under test.
- **Guard:** The full-page browser case requires one v2 foundation definition and retains the unchanged 1,500 ms limit for all 100 rows. Render marks distinguish startup time from synchronous screen construction. Production styles, controls and paging remain unchanged.
