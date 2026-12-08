### A filter address is ready before its rows render

- **What happened:** The Grids table browser test saw zero rows after opening the draft filter, although three rows matched (#5119).
- **Root cause:** The view tab navigates to a new document. Its URL commits before the harness module renders the filtered table. Waiting for the URL and layout settlement did not establish that the rows existed.
- **Error class:** A browser test treats navigation or layout readiness as application-data readiness.
- **Guard:** The filter test now waits for the concrete three-row filtered state before asserting the count and selecting a row. Its existing URL, selection and error assertions remain; the existing browser deadline bounds the state wait without a sleep, retry or budget change.
