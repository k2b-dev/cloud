### A page swap dropped unsaved administration settings

- **What happened:** Clicking another administration page discarded a changed settings draft without a question. After a save with an unclear outcome, "Check current state" did nothing.
- **Root cause:** The shared draft only listened to `beforeunload`, which a page swap never fires. The check used a soft refresh, which keeps an island whose props did not change or that holds unsaved input.
- **Error class:** A page moved to in-place navigation while a helper it shares still relied on the document load.
- **Guard:** `settings-leave.browser.test.ts` leaves a draft by link and Back and checks an unclear save in the real administration shell. The `app-navigation` check rejects a `beforeunload` listener without a page swap guard in applications and in the platform package.
