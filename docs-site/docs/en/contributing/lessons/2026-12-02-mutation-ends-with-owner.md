### A mutation went on talking to a page that was gone

- **What happened:** In Gateway Ops (#5113) an operator command whose row left the page still started its outcome read and showed a toast when its answer came. Each island had to check `abortSignal.aborted` after every `await` by hand, and some did not.
- **Root cause:** `mutation.create` registered no cleanup with its Solid owner, so `onSuccess`, `onError` and its state writes ran for a component that no longer existed.
- **Error class:** Work that outlives its owner reaches the page after the page left it.
- **Guard:** A mutation created inside an owner ends with it: no hook but `onFinally`, no state change, new calls `"dropped"`; `abortOnCleanup: true` aborts the request too. Tests in `packages/stdlib/src/solid/mutation.test.ts`. A row's mutation is created with `mutation.keyed` in the list's component, which keeps it across a re-rendered row and lets a key go when its rows are gone and its call ended; the five places on main that created one in the row are converted.
