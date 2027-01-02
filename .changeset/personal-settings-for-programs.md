---
"@k2b/cloud-product": minor
---

A program with all rights of its person, such as one with a personal API key, now finds in the search in Accounts what that person finds in the browser, as far as its sign-in allows. The settings of the Dashboard, saved places in Weather and webhooks in Tools are the same for the person and such a program, as far as its scopes allow. The APIs for these things tell a service account with rights of its own that they need a person. The search in Accounts and the capabilities for saved places in Weather say so with status 400 and the code `ONLY_FOR_PEOPLE` instead of 403. A key whose scopes do not allow the call still gets 403. When administrators find their own service account in that search, it opens on their page for service accounts.
