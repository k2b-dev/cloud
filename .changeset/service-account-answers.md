---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

`cld service-accounts` now says when your sign-in lacks the scope `admin`, and names the command that signs in with it. The routes for the service accounts of an object answer with the code `ADMIN_SCOPE_REQUIRED` for such a sign-in. Until now you read that only people who manage the object can do this, also when you do.

People who delete service accounts at the same time no longer get "Try again" because of each other. If the answer to `cld service-accounts rm` gets lost, the command says that the account is gone. Until now it said that the account does not exist.

If Cloud cannot build the answer for a new service account or a new API key, it now creates neither. Until now an account with a key that nobody had seen could stay behind.
