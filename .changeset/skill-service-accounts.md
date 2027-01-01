---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

You can share a Skill that you manage with your own service account that has rights of its own, through the API or with `cld assistant skills access grant`. The account can then use this Skill at the level you chose, View or Edit, and nothing else of yours. The access of the account rests on one entry in the list of shares: the one through which you managed the Skill when you added the account, such as your own or that of a group. When you no longer manage the Skill through this entry, the access stops, and it works again when you do. If this entry is removed, the access of the account is deleted too. When you manage the Skill through another entry, also a new one of your own, add the account again. Only you can do this. Being an administrator of Cloud is not enough to share a Skill with such an account.

The API key of an object, such as a Space or a contact book, can now also use a Skill that is shared with its account, at most with Edit.

Neither your own account with rights of its own nor the account of an object can create a Skill or a Project, and Projects stay closed to both. As before, the API key of an object can read the Skills that applications bring along, but not change them. Your own account gets such a Skill only after somebody shares it with the account.
