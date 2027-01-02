---
"@k2b/cloud": minor
---

**Breaking:** If your application accepted scopes with its own name in front, name them in `scopes` when you call `takeOverServiceAccounts()`. A scope that you leave out gives an old key no access any more.

A converted key never allows more than its application allowed before. One thing is new: an old key that still works can also read what is public.
