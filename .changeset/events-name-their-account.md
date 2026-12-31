---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

Cloud knows which service account caused an app event. When your application passes the ID of the running request to `publish()`, Cloud keeps the account that acts in this request beside the event. Nobody who receives the event gets it: no handler of an application, no Code and no command of `cld`. Events look the same as before. For a person, for another request and for work outside a request Cloud keeps nothing. Naming the request stays voluntary, and `publish()` accepts no account from an application.

- In a request of a service account your application now sees `x-request-id` and `context.requestId` with an ending, for example `req-17~sa-Vq3x0ZkP1aE`. So two accounts never share an ID, although callers choose it. The ending does not show which account it is. The same call sent again keeps its ID, and the IDs of people stay as they were sent.
- Events, the audit log and the history of capabilities have the ID without the ending, so you find a call with the ID that the caller sent. The history and the search of the audit log also accept the ID with the ending. What your application stores itself has the ending.
- An event at the limit of 4096 bytes is accepted, and one that is a byte larger is refused with the same message, in `publish()`, `cld events` and the catch-up of Code.
- You can update Core and your applications in any order. No event waits or gets lost.
- The account can be missing or wrong. It never decides about access and is no proof of who made a change. Administrators can see it in the raw data of a message that could not be delivered.
- If your applications have separate database roles, grant each of them `SELECT` and `INSERT` on the new table `events.outbox_accounts`. Without the grant, events go on as before, but Cloud does not know the account of an event, and the application logs one warning. With the grant, an application can read and write the accounts of the waiting events of all applications. See [Grant access to separate database roles](https://cloud.k2b.dev/en/docs/operations/deployment-upgrades#grant-access-to-separate-database-roles).
