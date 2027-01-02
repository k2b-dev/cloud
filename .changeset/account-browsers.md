---
"@k2b/cloud-product": minor
"@k2b/cloud": minor
---

**My account → Sign-in and devices** lists the browsers you signed in with during the last 90 days: this browser first, then the others by their latest sign-in, each with its system, approximate place, first and latest sign-in, and how you signed in. A browser that is new has a mark for seven days. Only you see the list. **Sign out everywhere else** ends your sign-ins in other browsers, the command line and connected programs, and the pairing of phones with the Cloud app. It says first what ends and what stays, and afterwards whether it worked.

Cloud now stores how you signed in with each browser. The upgrade adds two columns to `auth.known_browsers` and changes no existing data. `knownBrowsers` in `@k2b/cloud/services` has the new function `listBrowsers`.
