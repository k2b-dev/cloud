### Keep independent file actions and read failures separate

- **What happened:** Restoring two entries or removing two favorites could silently lose the second action. Failed reads looked empty and restore feedback could name the wrong place.
- **Root cause:** An exclusive mutation spanned unrelated rows, failures became empty lists and messages assumed the original path.
- **Error class:** Shared mutation and ambiguous view state.
- **Guard:** Files start, trash and history tests hold simultaneous requests, retry missing reads and check the actual destination and phone layout.
