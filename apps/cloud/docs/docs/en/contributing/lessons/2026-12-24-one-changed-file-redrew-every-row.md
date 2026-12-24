### One changed file drew every row of the folder again

- **What happened:** The WebKit test for the folder poll once found the list 52 px further down, exactly one row. 272 repeats, also under load, did not show it again. They did show that every row built its preview and its dates again when one file changed.
- **Root cause:** The rows were keyed by path, but a poll brings new objects for all of them, and each row followed its object. The preview was also built by a plain function call in the markup, which runs again with every signal it reads, such as the file being opened. Whether that caused the jump is not proven. WebKit holds a list at what it shows, and that was replaced in every row.
- **Error class:** A list that keeps its rows but redraws what is inside them.
- **Guard:** `LiveRefresh.browser.test.ts` watches the list during a poll that renames one file and expects no element of any other row to be replaced.
