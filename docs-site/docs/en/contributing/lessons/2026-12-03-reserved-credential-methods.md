### Apply reserved account policy at credential boundaries

- **What happened:** Credential methods did not consistently follow the account's reserved policy.
- **Root cause:** Registration and credential use checked general eligibility without the reserved identity rule.
- **Error class:** A special account policy is enforced at only some service boundaries.
- **Guard:** `emergency-methods.integration.test.ts` checks registration, existing credentials, both pairing flows, signed device commands, session issuance and validation, and identity changes between credential steps. `identity-oauth-issuance.test.ts` checks terminal issuance before a token or session family becomes usable.
