### Only one app of an installation could build indexes in the background

- **What happened:** Core logged "indexes are unavailable" and ran without its missing indexes when Pulse had built an index first ([#6523](https://github.com/k2b-dev/cloud/issues/6523)). Queries worked, but slower.
- **Root cause:** The shared build lock `cloud:concurrent-index-build` named no owner. Sync then stores the name of the application that opens the lock first, and refuses every other application because the stored owner differs from its declaration. The lock is opened only for a missing index, so a complete database hid the failure.
- **Error class:** A resource shared by several applications that takes its identity from whichever application starts first.
- **Guard:** Check: `shared-mutex-owner` requires an owner for every mutex declared in `packages/cloud/src`; exceptions name why only one application opens the lock. Test: `concurrent-index-transient.integration.test.ts` opens the exported lock from two applications. The lock has a new id, because installations keep the old owner on the old one.
