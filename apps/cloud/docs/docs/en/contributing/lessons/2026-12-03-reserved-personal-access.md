### Apply account policy to personal access

- **What happened:** Personal credentials and authorizations did not consistently follow the account's reserved policy.
- **Root cause:** Creation and use checked general account eligibility without the reserved identity rule.
- **Error class:** A special account policy is enforced at only some credential boundaries.
- **Guard:** `emergency-methods.integration.test.ts` checks API key creation, use, removal, OAuth access, personal mandate creation, confirmation and use, and the SSH boundary. It retains standalone and agent service-account mandates as controls. `reserved-account.integration.test.ts` checks authorization, pending consent, direct code creation and device decisions. `identity-oauth-issuance.test.ts` checks short codes, offline access and existing refresh families. Each suite retains the directory account with the same name as a control.
