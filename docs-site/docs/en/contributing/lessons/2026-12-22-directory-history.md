### An unavailable directory request left a duplicate entry behind

- **What happened:** Selecting another contact and getting a network error left two copies of the previous contact in history. Back appeared to do nothing.
- **Root cause:** The directory pushed its target before loading it. Replacing the new entry on failure kept its predecessor as well.
- **Error class:** A query and browser history commit at different times.
- **Guard:** `Directory.browser.test.ts` holds a request, rejects it and checks the address and history length through retry, Back and Forward. `nav-query.browser.test.ts` checks entry metadata on failure, retry and traversal.
