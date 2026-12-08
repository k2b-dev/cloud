### A completed create stays successful when its follow-up read fails

- **What happened:** Creating a client displayed its secret, but a failed list refresh silently left the previous client list on screen.
- **Root cause:** The follow-up loader discarded transport failures instead of retaining a query error with an explicit recovery action.
- **Error class:** A successful write hides a failed reconciliation read.
- **Guard:** OAuthScreen.browser.test.ts refuses the post-create list read, verifies that the secret stays available, and retries the read without another create. The v2-data-pattern check prevents new manual request state.
