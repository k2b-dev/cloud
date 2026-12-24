### Cancelling a read after Back left the address ahead of the visible list

- **What happened:** A user pressed Back and changed a filter before the list arrived. When the filter failed, reloading the page showed a different list.
- **Root cause:** Back moved the address before the read. The new filter took over the read and lost the information needed to restore the address.
- **Error class:** A later request loses an earlier request's pending history change.
- **Guard:** `nav-query.browser.test.ts` covers cancellation, failure, retry, and interruption by another control. `nav-history.engine.test.ts` visits two entries with identical addresses and checks that cancellation restores only the current entry and keeps Forward available.
