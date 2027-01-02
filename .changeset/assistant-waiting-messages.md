---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

Messages that waited in a chat with Gustav during the update are answered afterwards, with their files, in their order and with the limit of the sign-in that sent them. If the sender may not go on, for example because their API key ended, the message says "Not sent" with the reason. The person can edit it and send it themselves, or remove it. Until now, a message of a program disappeared from the queue if it could not be sent after **Send now**, because a usage limit was used up or because Cloud could not confirm that the running answer had stopped. It stands in the queue again. The person can send it again or remove it, and later messages wait for that.

From this version on, an answer that Cloud interrupts, for example by an orderly stop of Core, says so, and the newest answer offers **Try again**. During this update, the Core from before it ends its answers, so they show "You stopped." although nobody did, with **Answer again**. If nothing of the answer was stored yet, only the question stands there, without a notice and without a button. Send the question again then. An answer whose worker was simply gone ends as interrupted. The chat keeps what was stored. Cloud does not start such an answer again by itself. Look at the last steps before you have it answered again, because Gustav may already have done part of the work.

If a file of a queued message has changed since, **Edit** leaves the message in the queue and says which file it is. **Try again** in a window that does not show the newest messages deletes nothing and shows them.

Programs with an API key that has all rights of its person use the same Assistant settings, memories and chats as the person in the browser. Accounts with rights of their own have no chats with Gustav.

If your application shows queued messages: the `error` of a queued message can now be one of `AiSenderRefusal` from `@k2b/cloud/ai/browser`. A failed turn can have the new code `sender_refused`.
