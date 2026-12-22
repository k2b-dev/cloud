### Opening file versions moved the dialog

- **What happened:** In Files administration, the first version moved when the server returned its comment and author.
- **Root cause:** The loading rows kept the dimensions of the previous layout. A comment credit took an extra line above the date.
- **Error class:** A loading state reserves the wrong space after a shared component changes.
- **Guard:** The Files administration browser tests hold the response, compare the bounds before and after it arrives, and reopen the same list at a different width. A long credit must wrap and keep its measured height on the next read.
