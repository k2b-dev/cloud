### Code HTTP outcomes follow the returned status

- **What happened:** A handler's recovery page hid an unexpected failure from the seven-day error count.
- **Root cause:** HTML always used status 200, and run accounting treated every valid returned response as successful.
- **Error class:** Execution success mistaken for request success. Preserve an explicit HTML status and count returned 5xx responses as failed runs while delivering their recovery content under the same data-access checks. Expected 4xx responses remain successful runs.
- **Guard:** SDK and hosting tests pin status passthrough and escaping. The HTTP runner integration matrix pins 500 versus 404 accounting, no retry and transient-data cleanup. Native inventory and receipt acceptance tests inject a provider failure and require a localized HTML 500 response, retained read checks and failed-run records.
