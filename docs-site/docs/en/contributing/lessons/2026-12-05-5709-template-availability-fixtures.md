### A newly available template still appeared in the HTTP rejection fixture

- **What happened:** Inventory template certification failed because the base-creation HTTP test expected its now-valid identifier to return 400.
- **Root cause:** The test hard-coded `inventar` as an unavailable template before inventory was implemented. Template acceptance tests covered installation but did not exercise this HTTP expectation.
- **Error class:** A changing feature registry invalidates a hard-coded negative fixture.
- **Guard:** The base-directory HTTP integration test rejects a deliberately unknown identifier and creates every available template from the registry, checking its sign and example table counts against its summary.
