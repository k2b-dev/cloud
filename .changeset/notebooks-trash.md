---
"@k2b/cloud-product": minor
---

In Notebooks, a deleted note now goes to the trash of its notebook with all notes below it, and a message offers Undo. The trash stands at the bottom of the sidebar. It shows who deleted a note, when, and when it will be gone. A note in it can be read but not changed. Whoever may delete a note may also restore it or delete it from the trash for good. After 30 days, Cloud deletes it for good. While a note is in the trash, it is missing everywhere else, and open links to it do not work. Someone who has the note open sees that it was deleted and loses nothing they typed before.

Deleting a note through the API (`DELETE /api/notebooks/{id}/notes/{noteId}`) or with `cld notebooks rm` also moves it to the trash now. Integrations that must remove a note at once delete it from the trash too. New commands are `cld notebooks trash list`, `trash restore`, and `trash delete`, and the API has the same under `/api/notebooks/{id}/trash`. Deleting a whole notebook works as before.
