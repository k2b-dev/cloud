### Retry transient GitHub reads within the existing deadline

- **What happened:** The release PR body check made an unrelated Mail gate red when GitHub CLI reported `unexpected end of JSON input` (#5043).
- **Root cause:** The check treated a truncated API response as a repository validation failure and attempted the read only once. The historical CI step failed after about 4.2 seconds, well before its existing 30-second command deadline.
- **Error class:** A transient read failure is indistinguishable from a deterministic validation failure.
- **Guard:** `release-pr-body-api.test.ts` drives retries with a controlled clock: transient HTTP statuses and invalid JSON can recover; authentication, permission and other permanent errors fail immediately; valid response validation stays outside retries. At most three reads and two short delays share the original 30-second budget, and exhaustion reports the unavailable endpoint with its cause.
