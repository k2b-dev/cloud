---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

People who manage an object can now give programs access to it with `cld service-accounts`, for every type that offers service accounts: `ls`, `add`, `set`, `replace-key` and `rm`. Install the command once for each profile with `cld plugins install service-accounts`. Every program gets an account of its own with a name, and an API key that has exactly the chosen level at exactly this object. A new key is shown once. With `--out` it goes to a file that only you can read.

The list of the accounts of an object says whether each key works, as `state`, and when the Code behind an account last ran, as `lastRunAt`. An application with a database role of its own therefore needs `SELECT` on the columns `id`, `code_id`, `created_at` and `started_at` of `code.runs`.

`GET /api/resources/types/<type>/service-accounts` answers where the application of a type manages its service accounts and which levels it offers. Creating an account takes an optional `picture`. An API key whose end is in the past is now refused with the code `API_KEY_END_IN_PAST` instead of `BAD_INPUT`, and replacing the key of an account that is not active with `SERVICE_ACCOUNT_NOT_ACTIVE`. Status and message stay the same.

`arg.rest()` of `@k2b/cloud/cli` takes `missing`, the sentence for a person who leaves out a required argument.
