---
"@k2b/cloud-product": minor
---

You can now share a notebook with your own service accounts, one with View and another with Edit. Each account finds the notebooks that were shared with it and those that are public, in lists, search, backlinks, linked notes, queries, the graph and Assistant tools, and no others. A program that signed in only to read Notebooks gets the same lists. When you no longer manage a notebook, the access of your account stops. When you manage it again, the access goes on.

The API key of a notebook can list and search too. It finds its own notebook and what else was shared with it.

Activity, versions, comments, replies and decisions about suggestions now say which program acted, such as "Anna via Backup script". The name stays after the account was deleted. What a program with all your rights wrote is yours to edit and undo in the browser. An account with rights of its own can undo an accepted or rejected suggestion only if it accepted or rejected it itself.

A sign-in without the right to read Notebooks now gets an error from the lists instead of an empty list. Deleting a notebook deletes the access to it and its service accounts in one step.
