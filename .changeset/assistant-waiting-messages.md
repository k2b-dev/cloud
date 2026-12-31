---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

Messages that waited in a chat with Gustav during the update are answered afterwards, with their files, in their order and with the limit of the sign-in that sent them. If the sender may not go on, for example because their API key ended, the message says "Not sent" with the reason. The person can edit it and send it themselves, or remove it.

An answer that Cloud interrupts, by this update or by an orderly stop of Core, says so and offers **Try again**. Cloud does not start it again by itself. Look at the last steps before you choose it, because Gustav may already have done part of the work.

Programs with an API key that has all rights of its person use the same Assistant settings, memories and chats as the person in the browser. Accounts with rights of their own have no chats with Gustav.

If your application shows queued messages: the `error` of a queued message can now be one of `AiSenderRefusal` from `@k2b/cloud/ai/browser`. A failed turn can have the new code `sender_refused`.
