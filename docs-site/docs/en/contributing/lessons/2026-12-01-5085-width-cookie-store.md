### Wait for width cookies before testing a reload

- **What happened:** The persistence browser test read the cookie store directly and failed the `cookie-store` repository rule.
- **Root cause:** Geometry settling does not guarantee that WebKit has stored a script's cookie write. The intercepted server request also needs the full cookie header from the browser store.
- **Error class:** A test observes one asynchronous effect before its owning store has settled.
- **Guard:** `persist-widths.browser.test.ts` awaits `storedCookie` for both dragged widths before reloading. The server-loader read documents why it needs the full header; the `cookie-store` rule and both browser engines check the contract.
