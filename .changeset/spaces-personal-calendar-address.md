---
"@k2b/cloud-product": minor
"@k2b/cloud": minor
---

You can subscribe to the calendar of a Space from another calendar app again. Under **Space settings → Integrations → Calendar feed** each person who can read the Space creates an address of their own and renews it when needed. The address is personal: anyone who has it can read this calendar without signing in, so do not pass it on. It stops working when you can no longer read the Space, or when your account is locked or expires, and works again when your access returns.

Addresses that were copied before do not work. Create a new one and subscribe with it.

The API returns `icalToken` only to the person it belongs to, otherwise `null`. `POST /api/spaces/:id/ical-token` creates the address, and `POST /api/spaces/:id/regenerate-ical-token` now renews the address of the person who asks and needs only read access. `readAuthorityOfPerson()` from `@k2b/cloud/services/identity` checks for a route without a sign-in whether a person may use an application now.
