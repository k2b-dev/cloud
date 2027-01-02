---
"@k2b/cloud": minor
---

Lists of access say whose account a service account is. Entries from `resolveDisplayNames()`, members from `toAccessMember()`, both principal pickers, and the lists of Skills, Projects and AI models carry the new optional field `serviceAccountOwner` with `organization`, `person`, `object` or `code`. In the search for accounts, every service account has it. Your own queries get the same word from `serviceAccountOwnerWordSql()` of `@k2b/cloud/server`, and an account you loaded from `serviceAccountOwnerWord()` of `@k2b/cloud/services`. It takes the place of `serviceAccountKind`, which is gone.
