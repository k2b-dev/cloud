### An effect without a confirmed result needs a record that a later run can finish

- **What happened:** Three steps of Files storage in a bucket lost track of their result. A lifecycle step could change the tree and crash before it saved its receipt. An aborted upload was marked as ended although the bucket had not confirmed it, so its parts could stay in the bucket. An inbox upload above the installation's object limit reserved space and then failed, so the space stayed reserved.
- **Root cause:** The effect and its record were committed separately, an unknown answer was treated as a success, and a check that needs no storage ran after the reservation.
- **Error class:** Unknown outcome recorded as a final one.
- **Guard:** `s3-lifecycle.integration.test.ts` rejects the receipt and the audit row of every lifecycle action and retries it. `s3-sessions.integration.test.ts` aborts an upload while the store gives no answer and checks that maintenance ends it. `s3-inbox.integration.test.ts` refuses a file above the limit and then uses the whole budget.
