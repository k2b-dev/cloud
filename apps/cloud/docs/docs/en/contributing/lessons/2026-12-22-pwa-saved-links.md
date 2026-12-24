### Preserve the selected workflow in saved iPad links

- **What happened:** A shared reception link opened the returns example. The implementation notes opened the list.
- **Root cause:** Translating the examples changed names in query parameters and fragments. The default screen hid the mismatch.
- **Error class:** A translated identifier breaks a shared link even though its page still opens.
- **Guard:** `showcase.browser.test.ts` checks the server response for all five earlier workflow links, the running frame and standalone fragments. It also checks Back and Forward after opening a selected person.
