### Keep recovery controls reachable after a failed import

- **What happened:** A reload notice covered “Send without quote” after the quote code failed to load.
- **Root cause:** Chat kept the failed send in the conversation with its own actions. The page still showed its persistent notice over them.
- **Error class:** Two surfaces compete to handle one failure.
- **Guard:** Chat checks the notice before sending and uses each recovery action in the browser. The import helper tests that dismissing one notice leaves a later notice open.
