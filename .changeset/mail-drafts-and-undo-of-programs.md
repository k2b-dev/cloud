---
"@k2b/cloud-product": minor
---

The lock on a draft and Undo in Mail are yours in the browser and in every program with all your rights. You finish a draft that your program began, take back an email that it scheduled, and undo a move that it made, and the program can do the same with yours. An account with rights of its own holds its own lock, and nobody else undoes its moves. Drafts and scheduled emails belong to everybody who may edit the mailbox. An account with rights of its own can save a draft that you began in the browser, but not one that a program with all your rights began, nor one that a service account began and a person took over.

An email that is sent twice with the same request goes out once, also when the browser and a program send it at the same moment.

Before a stored command of a program runs, Mail checks its key or OAuth token, its account, and the access to the mailbox. If one of them is gone, the command fails with a reason that says what to do. An email that was not sent goes back to the drafts with its attachments.

The activity of a mailbox names the account that ordered an Undo, beside the one that ordered the move. Scheduled emails go on naming the account that ordered them after it was deleted.
