### Composer behavior tests read the editor before it mounts

- **What happened:** The occupied-seed Mail composer behavior test intermittently failed with a null DOM lookup, turning unrelated pull request gates red.
- **Root cause:** The test passed an asserted `.cm-content` lookup to `EditorView.findFromDOM` before the asynchronous editor mount completed. A bounded flush loop did not guarantee editor readiness on a slow runner.
- **Error class:** A behavior test reads an asynchronously mounted component before observing its readiness.
- **Guard:** Convention: use `waitForEditor` in `MailComposer.behavior.test.tsx` before reading or interacting with the composer editor after a mount or asynchronous step. The helper waits for `.cm-content` within the test timeout and checks that its `EditorView` exists.
