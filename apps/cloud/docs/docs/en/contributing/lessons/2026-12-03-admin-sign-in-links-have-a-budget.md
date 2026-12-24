### An administrator could mail sign-in links without a limit

- **What happened:** The administrator's "send sign-in link" deed had no limit of its own. A repeated press, a retry button or a script could mail one inbox, or many, as often as it liked; a review found it when a retry made repeating easy.
- **Root cause:** The public sign-in link request is limited, but the administrator path was trusted because only administrators reach it. Each link is a mail and a live sign-in token.
- **Error class:** A deed that sends mail or creates a credential is limited only where strangers can reach it, not where trusted callers repeat it.
- **Guard:** `accountsAppService.user.sendLoginLink` counts each link per account and per administrator on the platform limiter; `login-link-limit.integration.test.ts` holds both budgets.
