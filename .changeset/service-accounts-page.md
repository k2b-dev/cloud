---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Your own account has the page **Service accounts** in place of **API keys**. A service account is an account of its own for a program, such as a form or a backup. You give it a name and a robot, and decide whether it reaches only what you add it to, or everything you may do. You see until when its key works and when it was last used, and you can replace the key without losing the access of the account. Old links lead to the new page. **Connect a tool** now stands under **Sign-in and devices**.

A first key lasts 90 days unless you choose 15 minutes, 1 hour, 30 days, 1 year, a day up to which it works, or no end. A new key in place of an old one keeps the end of the old one unless you choose another. This holds on the page and in the section "Service accounts" of an object. For a key that ends within a day, Cloud shows the time of day.

Before you create a key for an account that may do everything you may do, the dialog says so. If you have to sign in again first, what you entered is still there afterwards. The forms for a passkey and for your contact details also keep it when you cancel that question.

Nobody can create a key only for AI models any more, and a new key for an account whose last key was one opens everything the account may do. Until the OpenAI-compatible API accepts keys of service accounts, no new program can connect to it.

The routes under `/api/me/api-keys` are gone. They answer `410` and name the page, so an older account plugin of `cld` tells people where to go and how to update it. Use `/api/me/service-accounts`. `@k2b/cloud/contracts` no longer exports `CreateUserApiKeySchema`, `CreateUserApiKeyResponseSchema` and their types.

If your application shows the service accounts of an object: on a phone, the line with the access, the key and its last use wraps and is no longer cut off. The dialog of an account reads the last use again when somebody looks at it, for example right after replacing a key. When somebody else deleted the account, the dialog says so and offers no change any more. While a new key is in sight, it also says when this key stopped working. The mark of a key that ends soon counts the days to the date that stands beside it.

The pages **Service accounts** and **Sign-in and devices** answer only the person who signed in, like the routes under `/api/me/service-accounts`.

**My account → Activity** also says when you create, change or delete a service account.
