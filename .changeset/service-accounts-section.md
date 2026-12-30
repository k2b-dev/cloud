---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

People who manage an object can now give programs access to it on its page, in the new section "Service accounts". Every program gets an account of its own with a name, a robot and a level, and an API key that works only at this object. A new key is shown once, and closing the dialog without a copy asks first. The section shows when a key ends and when it was last used, and for an account of Code when its Code last ran. Keys can be replaced and accounts deleted there. An application shows the section with `<ServiceAccounts type id />` from `@k2b/cloud/access/v2` for every type that declares `serviceAccounts`. The documentation page "Build an app with service accounts" goes through a small example application that has all of it.

`openProfilePictureDialog()` of `@k2b/cloud/account/ui` takes a `signal` that closes it.
