---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** `createUserApiToken` and `createStandaloneApiToken` of `serviceAccountCredentials` in `@k2b/cloud/services` no longer take `access`. Both functions refuse a call that still passes `access`. Leave it out. No key can be limited to AI models any more.

Programs such as a dictation app can use your AI models through the OpenAI-compatible API again, now with the key of one of your service accounts. A key that may do everything you may do works at once. An account that reaches only what you add it to works after you let it use your AI models with `POST /api/ai/gateway/access`. It then reaches your models and nothing else of yours: no chat, file or Skill.

All these requests use the models that you can use at that moment, and count toward your one usage limit. When you remove the account from the list, its next request fails, also one that is still waiting for its turn. The usage in the administration names the account that asked, until its person is deleted: in `cld admin ai usage runs` and in the API as `serviceAccountId` and `serviceAccountName`.

A service account of the organization opens the API with its usual key, and finds there the models that are shared with it. Keys from before that were only for AI models stay ended.
