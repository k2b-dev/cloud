---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

You can share a Skill that you manage with your own service account that has rights of its own, through the API or with `cld assistant skills access grant`. The account can then use this Skill at the level you chose, View or Edit, and nothing else of yours. When you no longer manage the Skill, the access stops. It works again when your entry in the list of shares gets Manage back, or when you return to the group through which you managed the Skill. If your own access to the Skill, or that of this group, is removed, the access of the account is deleted too, so add the account again. Also add it again when you manage the Skill in another way than before, for example through a group and no longer through your own entry. Being an administrator of Cloud is not enough to share a Skill with such an account.

The API key of an object, such as a Space or a contact book, can now also use a Skill that is shared with its account, at most with Edit. A Skill cannot be shared with the account with which an application itself signs in: that account uses only the Skills that applications bring along. Cloud refuses such a share and says why, and the search for recipients of a Skill no longer offers these accounts.

Neither your own account with rights of its own nor the account of an object can create a Skill or a Project, and Projects stay closed to both. As before, the API key of an object can read the Skills that applications bring along, but not change them. Your own account gets such a Skill only after somebody shares it with the account. The list of shares at a Skill returns `atRest: true` for an entry that gives nothing at the moment.
