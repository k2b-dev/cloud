### A document load does not settle its fallback report

- **What happened:** The page-swap browser test could assert on an empty fallback-report list even after the replacement document was ready. Holding the report past the old polling window reproduces that failure.
- **Root cause:** The report uses a keepalive request, independent of the replacement document. The test capped its wait at 50 polls of 20 ms instead of waiting for report completion.
- **Error class:** A fixed polling window races an asynchronous effect owned by another request.
- **Guard:** The fallback cases await a server signal emitted after the report is recorded, registered before triggering navigation. A delayed-report case holds collection until two seconds after document-ready, beyond the old one-second window, and still checks one document load and the report's privacy headers. The existing page and test timeouts stay unchanged.
