---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Monitoring systems now read the metrics with a service account. The page **Metrics** has the section "Service accounts" in place of the tokens: each account has a name, a picture and an API key of its own, and you can replace the key of one monitoring system without touching the others. Only administrators manage these accounts.

- **Your metrics tokens go on.** When Gateway operations starts after the update, each valid token with the scope `metrics:read` gets an account of its own, so your monitoring needs no change. Every other metrics token ends, because it could not read the metrics. The command that counts the keys before the update lists these tokens.
- **`cld admin metrics tokens` is gone.** Use `cld service-accounts ls`, `add`, `replace-key` and `rm` with `gateway-ops.metrics cloud`. These commands are a plugin of their own: install it for each profile with `cld plugins install service-accounts`. The routes `/api/gateway/metrics/tokens` answer `410` and name the new command.
- **An account of the metrics reads only the metrics and what is public.** It needs no further access. Its API key is the only way to sign in: an OAuth client that uses such an account gets `403`.
