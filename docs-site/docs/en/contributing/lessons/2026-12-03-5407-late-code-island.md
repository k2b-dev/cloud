### A late bridge must recognize an already loaded frame

- **What happened:** The Code-frame fix covered a bridge that connects before
  the first load, but lacked a controlled test for an island loaded afterward.
- **Root cause:** A completed wrapper means the inner frame's first load
  happened before the island could register its listener. Its load counter
  must start at one when the port answers ready.
- **Error class:** A lifecycle test covers only one order of independent
  document loading and client initialization.
- **Guard:** Hold the island bundle until the wrapper reports `complete`,
  release it, wait for the real theme round trip, and trigger a refresh meta.
  The route's second answer must replace the first. Removing the completed
  wrapper's load-counter initialization makes this case fail. Production
  code and test deadlines stay unchanged.
