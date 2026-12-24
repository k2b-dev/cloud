### Reserved accounts need consistent sign-in and lifecycle rules

- **What happened:** Emergency account behavior differed between sign-in and lifecycle operations.
- **Root cause:** General account operations did not consistently apply the reserved identity policy.
- **Error class:** A special account policy is enforced at only some service boundaries.
- **Guard:** `emergency-login.integration.test.ts` exercises sign-in requests and verification, expiry changes and maintenance, provider transitions, and a usable session after token recovery.
