### Searching reset the saved position of the account list

- **What happened:** Returning from a search could show the first accounts even after the reader had scrolled down a saved page.
- **Root cause:** Loading rows still used the key of the previous result. Their position replaced the position of the real rows.
- **Error class:** A temporary display wrote to the state of a confirmed result.
- **Guard:** The account browser test starts from a saved page, scrolls through further results, searches and checks the restored position on Back.
