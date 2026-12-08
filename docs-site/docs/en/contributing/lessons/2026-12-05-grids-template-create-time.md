### A generic creation error hid its cause while one test created three bases

- **What happened:** A failed template creation returned a generic retry message without logging its cause. The integration test also bundled three roughly one-second base creations under one five-second limit and could time out under load.
- **Root cause:** The service converted Grids storage and schema errors to a generic response without a diagnostic warning. Publication assertions and two SQL-budget setups shared one test callback even though each setup had an independent assertion.
- **Error class:** A failure cause vanishes behind a generic error; one integration test bundles several expensive setups under one limit.
- **Guard:** Base integration tests assert one warning with the original timeout cause, creation phase and base ID, and assert that free-form schema content is absent. Publication and parameterized SQL-budget cases each create one base under the unchanged timeout and retain the exact 36/37-statement guards.
