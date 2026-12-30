---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

An app event can say which service account caused it, and never which person. When your application passes the ID of the running request to `publish()`, Cloud adds the account that acts in this request as `cause.serviceAccountId`. For a person, for another request and for work outside a request the field is missing. Naming the request stays voluntary, and an application cannot write the account itself. The field is a hint about the origin and gives nobody a right.

- What Cloud adds does not count toward the 4096 bytes of an event. Code and applications that listen to events run unchanged.
- In a request of a service account your application now sees `x-request-id` and `context.requestId` with an ending for this account, for example `req-17~sa-Vq3x0ZkP1aE`. So two accounts never share an ID, although callers choose it. The same call sent again keeps its ID, and the IDs of people stay as they were sent.
- You can update Core and your applications in any order. Until both are updated, some events have no account, and none waits or gets lost.
- `appEventFixture()` from `@k2b/cloud/events/testing` takes `serviceAccountId` for your own tests.
