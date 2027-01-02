---
"@k2b/cloud-product": minor
"@k2b/cloud": minor
---

Service accounts reach in Grids what is shared with them and what is public, and nothing else. The account with which an app itself signs in reaches only what is public. An account of a base or of a person can now list, search, query and export every base that it has access to, and copy records from them into a base where it has Write. The lower of its access and its sign-in counts, for every account. To start, retry or cancel an export, the sign-in has to allow writing, also for a base that the account only reads. Only people, their personal keys and accounts of the organization create or import a base and see it in the trash.

A person can go on in the browser with an import or a permanent removal that a personal key began, and the other way round. A file upload goes on when the request is sent again with the same idempotency key: Cloud then answers with a new stream reference to the same upload. The reference of the first sign-in does not work in the second one. A permanent removal now stops before the next item if the account or the API key that confirmed it does not work any more. It then shows as failed, and whoever confirmed it can start it again.

For developers: `actsForPersonId(account)` from `@k2b/cloud/services` returns the person whose current rights a service account uses, or `null`.
