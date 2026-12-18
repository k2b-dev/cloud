### Leaving Files could drop work and lose a visitor’s place

- **What happened:** Leaving a workspace stopped uploads silently. Back could leave a public folder tree.
- **Root cause:** The queue ended with its island and folder history lived only in a local signal.
- **Error class:** Page-local state without navigation handling.
- **Guard:** The upload panel browser test checks the leave veto and continued progress. The public data browser test reloads a nested folder and traverses Back and Forward.
