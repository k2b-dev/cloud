### Steps folded inside their own resize delivery

- **What happened:** WebKit reported "ResizeObserver loop completed with undelivered notifications" in a test of `Steps`. The run belonged to a pull request that had not touched the component, and it left the merge queue. The same commit had passed before.
- **Root cause:** `Steps` watches its own box and folds in the observer's callback. The fold changes the height of that box, and a delivery only goes on to deeper boxes. When `settled()` observed the page's outermost box in the same delivery, the change counted as deeper and nothing was reported.
- **Error class:** An observer's callback changes the size of the box it observes.
- **Guard:** The fold waits for the next frame, in the live component and in the script before the first paint. A browser test changes the width without `settled()` and fails on any reported loop, in every run and in both engines. No repository rule: a rule cannot tell whether a callback changes the size of its own box.
