---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** `createUserApiToken` and `createStandaloneApiToken` of `serviceAccountCredentials` in `@k2b/cloud/services` no longer take `access`. Both functions refuse a call that still passes `access`. Leave it out. No key can be limited to AI models any more.

Programs such as a dictation app can use your AI models through the OpenAI-compatible API again, now with the key of one of your service accounts. A key that may do everything you may do works at once. An account that reaches only what you add it to works after you let it use your AI models. This opens your models and nothing more.

Gustav's settings have the tab **AI gateway** for this, in place of **API access**. It shows the address and the ID of each of your models, with a button to copy it, and the service accounts that you let use your models, with the time the key of each was last used. You can add one of your accounts there, create a new one with its key, or remove one. Programs use `/api/ai/gateway/access` for the same list.

All these requests use the models that you can use at that moment, and count toward your one usage limit. When you remove the account from the list, its next request fails, also one that is still waiting for its turn. The usage in the administration names the account that asked, until its person is deleted: in `cld admin ai usage runs` and in the API as `serviceAccountId` and `serviceAccountName`.

A service account of the organization opens the API with its usual key, and finds there the models that are shared with it. Keys from before that were only for AI models stay ended.

Gustav's settings ask before you lose an open change when you go Back or open something in the sidebar. This also goes for a Skill and for your personal settings.

For application authors: in an editor from `@k2b/cloud/access/v2` with `ownAccounts="only"` and one level, each row has a button that removes the account, and the text of `entryDetail` stands in place of the owner. `accountLastUsed` gives the words about the last use.
