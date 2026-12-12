### Live revisions repeatedly updated unchanged message actions

- **What happened:** Unfocused Chat bursts timed out under WebKit before the browser tests could return focus and exercise unread-gap recovery. Messages eventually rendered and were announced, but each batch took longer as the feed grew.
- **Root cause:** The thread-presence flag read the whole open conversation through a plain getter. Every live revision invalidated message action hints even when that flag stayed false, repeatedly updating the menus of existing messages. A memo now propagates only a changed flag.
- **Error class:** Reactive over-invalidation through a derived scalar getter.
- **Guard:** The strict unfocused-burst and resync browser tests in `ChatWorkspace.browser.test.ts` retain their existing delivery timeouts and also require the newest message to be in the viewport before focus returns. WebKit runs cover both tests.
