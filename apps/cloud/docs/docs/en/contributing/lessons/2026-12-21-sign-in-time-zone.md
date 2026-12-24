### A first visit could interrupt sign-in while the form loaded

- **What happened:** A fresh browser with a different time zone requested the sign-in page twice. WebKit reported an interrupted module import.
- **Root cause:** The layout reloaded the page to localize server-rendered times even though the form displayed none.
- **Error class:** A preference update interrupts an in-progress form.
- **Guard:** `pages/auth/page.render.test.ts` checks that all sign-in methods record the time zone without a reload. Layouts with local dates retain the default reload.
