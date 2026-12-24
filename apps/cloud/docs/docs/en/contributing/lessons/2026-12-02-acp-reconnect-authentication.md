### Preserve sign-in errors when reconnecting an event stream

- **What happened:** An expired login during stream reconnection left the editor waiting until the person stopped the turn.
- **Root cause:** The stream retry loop treated every thrown fetch error as a dropped connection, including sign-in errors. ACP also assumed every generic host error meant sign-out, although maintenance and token-refresh failures use the same error class.
- **Error class:** Unclassified host errors cannot distinguish permanent credential rejection from temporary transport failures.
- **Guard:** `packages/assistant/src/cli/acp.test.ts` and `cli.test.ts` require typed sign-in failures to surface while maintenance, refresh timeouts and legacy host errors reconnect. `packages/cloud-cli/src/index.test.ts` checks the real host's credential error codes through a separately bundled module.
