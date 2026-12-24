### A template search offered results from the previous page

- **What happened:** While a search loaded, people could still choose an old result. A failed search left the previous page’s **More** button active. A search with no matches said the catalog was empty.
- **Root cause:** The picker displayed the last successful response during a refresh and read its cursor even after an error. Tests for template management ran against a separate, unused copy of the administration screen.
- **Error class:** A choice and its paging controls outlive the query that produced them.
- **Guard:** The picker tests hold a response, reject a page, retry it and deliver a superseded response last. The administration tests exercise the live screen’s grant and save actions. The folder browser tests choose a template by keyboard and touch and check the destination of the write.
