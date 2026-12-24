### The trash read error repeated its retry instruction

- **What happened:** The error told the reader twice to try again.
- **Root cause:** An older two-sentence message repeated the action now supplied by the shared failure state.
- **Error class:** A translated message and a control both own the same instruction.
- **Guard:** The Grids trash browser suite checks the complete error sentence and a single retry button. It retries the read with the same cursor.
