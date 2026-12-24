### Revoking an old version must preserve the current Code

- **What happened:** Revoking an inactive approved version paused the Code, cancelled current subscriptions and could replace a policy pause reason.
- **Root cause:** Revocation changed Code state without checking whether the version was active. Several presentation contracts also retained the historical approved status.
- **Error class:** Applying a version-scoped lifecycle change to its owning resource without checking the active version.
- **Guard:** The version integration suite checks inactive revocation for active and policy-paused Code, current-state retries, activation cancellation without overwriting an existing rollback failure, and page refusal independently of Code state. Code page and Assistant render tests check distinct revoked text and replacement actions in English and German, including switching on an already approved newer version.
