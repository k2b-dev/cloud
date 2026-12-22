### Retrying a page lost keyboard focus in Mail

- **What happened:** The inbox kept its first 50 conversations after a failed request. Retrying loaded the next 50 but left focus on the document body.
- **Root cause:** The query finished loading before an effect copied its new rows into the list. The list observed a completed request with no new rows and released the pending focus.
- **Error class:** A derived list publishes its data and loading state in separate updates.
- **Guard:** `mail-v2.browser.test.ts` fails the first continuation and retries by click and Enter. Both requests must use the same cursor, and focus must land on conversation 51.
