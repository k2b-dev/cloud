---
"@k2b/cloud-product": minor
---

**Breaking:** The text in the input of a chat with the Assistant belongs to the person who writes it. You find it on all of your devices, on the computer and on the phone. Nobody else gets it, and none of your programs and agents either.

- If you wrote different texts on two devices or in two windows, the Assistant shows both, and you decide which one stays. The phone does this now too. Before, its own text replaced the stored one, even when it was older.
- A message that is sent again after a lost connection arrives once.
- When you take a waiting message back, its text goes behind what you have written meanwhile.
- After you send a message, its quotes no longer stay in the input on the computer.
- `cld assistant` sends while a text waits in the input of the chat, and leaves that text alone. If the chat is busy, the message joins the queue and `cld` says so.
- A message that the phone could not send, or was still sending when the app ended, keeps its words and quotes after a restart of the app, with "Send again". Its photos and files are gone then. The message names them, and you send only the text or discard the message.
- If the storage of the phone is full, a line above the field says so. Your text then stays only until you close the app.

Update the commands of the Assistant for `cld` with `cld plugins update assistant`. Older ones no longer send a message; they say what to do and change nothing. A page of the Assistant or the app on your phone that stays open during the update goes on working.

When Core starts for the first time, it gives each stored text to the person to whom the chat belongs.
