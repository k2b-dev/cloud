---
"@k2b/cloud-product": minor
---

A program with all rights of its person, such as one with a personal API key, now finds in the search in Accounts what that person finds in the browser. The settings of the Dashboard, saved places in Weather and webhooks in Tools are the same for the person and such a program, as far as its scopes allow. The APIs for these things tell a service account with rights of its own that they need a person. Capabilities of Weather and Accounts say so with status 400 and the code `ONLY_FOR_PEOPLE` instead of 403. A key whose scopes do not allow the call still gets 403. In that search, your own service account opens on your page for service accounts.
