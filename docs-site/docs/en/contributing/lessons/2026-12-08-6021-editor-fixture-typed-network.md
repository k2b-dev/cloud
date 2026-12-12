### A catch-all fetch mock broke the tag suggestions behind green tests

- **What happened:** The Notebooks editor behavior test logged
  `TypeError: {} is not iterable` from the tag suggestions seven times in each
  run, and every test still passed.
- **Root cause:** One test replaced `fetch` with a mock that answered every
  request with `{ version: null }`, the body of the `version-before` route. The
  tag suggestions read that body as their tag list. The editor's completion
  wrapper logs a failing source and returns no suggestions, so no test saw the
  error. The fixture also let the editor's other requests reach the real
  `fetch`, where they failed silently.
- **Error class:** A test mock answers a route with a body that does not match
  the route's response type, and the code under test only logs the failure.
- **Guard:** The editor fixture in `NoteEditor.behavior.test.tsx` answers a
  fixed table of routes. Each body is checked with `satisfies` against the
  route's `InferResponseType`. A request outside the table or a
  `console.error` during the test fails it.
