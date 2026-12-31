---
"@k2b/cloud-product": minor
---

You can share a mailbox that you manage with your own service account that has rights of its own, through the API or with `cld mail access grant`: with View or Edit, for the whole mailbox or for assigned conversations only. When a conversation is assigned, the account of a person is offered only to its owner, to a program with all rights of the owner, and to the account itself. When you no longer manage the whole mailbox, the access stops. It works again when you manage the mailbox in the same way as before. If you manage it in another way, for example through a group, add the account again. Being an administrator of Cloud is not enough. The list of access returns `atRest: true` for an entry that gives nothing at the moment.

What a service account sees in Mail now follows only its access, in lists, search, messages and live changes. The account of a mailbox can also read another mailbox that somebody shares with it. Conversations can be assigned to every service account with rights of its own, except Code and the account with which an app itself signs in. A saved view can filter by anyone to whom a conversation can be assigned: also by a service account, and by somebody with access to assigned conversations only. An assignee ID counts the same in capital and small letters, also in a search and in a saved view.

Pinned and hidden mailboxes, private saved views and "Mine" are the same for you in the browser and in a program with all your rights. An account with rights of its own has its own private saved views.

Comments, the activity list and kept conversations go on naming a service account after it was deleted, and they name you beside an account that belongs to you.

When you remove people from a conversation with the Assistant, the confirmation names who was removed. When you assign others in their place, it names who is assigned now, and when you clear the whole assignment, it names nobody. The Assistant, other programs and the list of who has access to a mailbox name service accounts in your language. The message that checks a new default sender is written in your language too.
