### Restoring a list on Back stalled WebKit twice

- **What happened:** Returning to a list could delay both the response handler and the first frame after the rows changed.
- **Root cause:** Each deferred scroll restoration added and removed a window wheel listener. WebKit spent time updating the page on both changes.
- **Error class:** Changing a document-wide event subscription on a frequent navigation path.
- **Guard:** A navigation test checks that Back and Forward share one passive wheel listener until teardown. Separate tests check that a wheel, touch, key, or pointer event still cancels a pending restoration.
