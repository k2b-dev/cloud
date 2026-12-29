---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

People who manage an object can now give programs access to it on its page, in the new section "Service accounts". Every program gets an account of its own with a name, a robot and a level, and an API key that works only at this object. A new key is shown once, and closing the dialog without a copy asks first. The section shows when a key ends and when it was last used, and for an account of Code when its Code last ran. Keys can be replaced and accounts deleted there. An application shows the section with `<ServiceAccounts type id />` from `@k2b/cloud/access/v2` for every type that declares `serviceAccounts`.

`cld service-accounts` does the same on the command line for every such type: `ls`, `add`, `set`, `replace-key` and `rm`. With `--out` the new key goes to a file that only you can read. An application with a database role of its own now needs `SELECT` on the columns `id`, `code_id`, `created_at` and `started_at` of `code.runs`.

`GET /api/resources/types/<type>/service-accounts` answers where the application of a type manages its service accounts and which levels it offers. Creating an account takes an optional `picture`.

`arg.rest()` of `@k2b/cloud/cli` takes `missing`, the sentence for a person who leaves out a required argument. `openProfilePictureDialog()` takes a `signal` that closes it.
