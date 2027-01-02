---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

After a restart, a mailbox no longer waits up to three minutes for its next change, such as moving a message. An application that stops now finishes the work it has received, and within one process the next worker starts only after the old one has finished. An answer of the Assistant or a preview that has not begun goes to the next worker. **If you restrict the subjects of an application's NATS account**, grant it `$JS.API.STREAM.MSG.GET.KV_<bucket>` before you update, for every ephemeral bucket in which it renews or deletes entries and for every pump bucket it uses. Without it, applications can disappear from the gateway. "Upgrade to Sync 7.4.1" in the NATS operations guide lists the buckets.
