### Shared German errors addressed the reader directly

- **What happened:** German access errors, the waiting game and offline notices switched to informal address in otherwise neutral interfaces.
- **Root cause:** The product text guide recommended informal imperatives, and separate catalogs repeated that wording across applications.
- **Error class:** Inconsistent voice in shared localized system messages.
- **Guard:** The German catalog test in `packages/cloud/src/ssr/PageError.test.ts` checks page errors, game invitations, Code access denials and offline recovery for direct address. The product text guide covers other shared messages.
