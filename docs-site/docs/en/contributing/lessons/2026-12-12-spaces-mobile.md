### A mobile task could send invisible defaults or lose a refused draft

- **What happened:** The task composer silently combined selected people with template IDs. A refusal left no way to correct the submission. Failed searches could show old results.
- **Root cause:** The template, visible fields, delivery state and directory results each outlived different user actions.
- **Error class:** Async state was reused without checking its owner or outcome.
- **Guard:** Quick Add exercises template selection, editing a refusal and restoring the outbox. The people picker test fails a second search and retries it.
