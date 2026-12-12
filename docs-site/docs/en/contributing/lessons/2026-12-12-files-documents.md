### Recover the affected document without losing other work

- **What happened:** One unreadable PDF blocked page extraction, an invalid copy name silently stopped a save, and a timed out office frame stayed busy.
- **Root cause:** The views had no local recovery for an individual file, invalid draft or failed launch.
- **Error class:** Missing recovery transitions.
- **Guard:** Selection.browser.test.ts retries one PDF with a page already selected. Markdown and editor behavior tests check invalid copy names and expired frames.
