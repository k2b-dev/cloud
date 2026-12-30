---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

You can share a Skill that you manage with your own service account that has rights of its own, through the API or with `cld assistant skills access grant`. The account can then use this Skill at the level you chose, View or Edit, and nothing else of yours. When you no longer manage the Skill, the access stops. It works again when you manage the Skill in the same way as before. If you manage it in another way, for example through a group, add the account again. Being an administrator of Cloud is not enough to share a Skill with such an account.

The API key of an object, such as a Space or a contact book, can now also use a Skill that is shared with its account, at most with Edit. A Skill cannot be shared with the account with which an application itself signs in: that account uses only the Skills that applications bring along. Cloud refuses such a share and says why, and the search for recipients of a Skill no longer offers these accounts.

Neither kind of account can create a Skill or a Project, and Projects stay closed to both. Skills that applications bring along stay available as before. The list of shares at a Skill returns `atRest: true` for an entry that gives nothing at the moment.
