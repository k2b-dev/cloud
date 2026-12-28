---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

OAuth programs need the scope `read` or `admin` to read administration. This covers every administration page and API, also for people who manage a group, and for WebSockets and event streams. Without one of these scopes, the administrator role has no effect on other pages and APIs either; for example, `GET /api/me` then omits the role `admin`. A program with `write` alone still changes administration. The browser, the mobile app, API keys, `cld`, and programs that already have `read` or `admin` work as before. The ID token, `/oauth/userinfo`, and `groups` do not change.
