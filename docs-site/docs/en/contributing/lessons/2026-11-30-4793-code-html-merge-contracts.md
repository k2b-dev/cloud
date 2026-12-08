### A Code feature must satisfy the contracts added on main

- **What happened:** The Code HTML page gate failed on application imports, Runner file routing, German presentation, API documentation, streamed CSV generation and browser downloads.
- **Root cause:** New templates were linked but unregistered, the file protocol path and script field lacked their owning declarations, and the file transport export lacked its API reference. The changed Skill description no longer matched its translation key. Creating a text encoder for every CSV row exceeded the existing workerd process memory budget. Tests also pinned the former SDK's minimum size and assumed Chromium filenames and local browser downloads.
- **Error class:** Incomplete feature integration across independently checked contracts, plus per-item native allocations in a bounded stream.
- **Guard:** The skill registration and pre-start application import tests, Runner envelope test, capability presentation test, API surface check, production workerd 100,000-row test, text and byte file-stream tests, authoring context ceilings and evidence assertions, and Chromium/WebKit download tests cover these boundaries.
