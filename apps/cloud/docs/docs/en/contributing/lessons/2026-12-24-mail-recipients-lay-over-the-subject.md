### A second line of recipients lay over the subject

- **What happened:** In a new message, recipients that needed a second line lay over the row below, on a phone and in a wide window. A tap on the subject hit the "×" of a recipient and removed that person without notice.
- **Root cause:** One rule lets the field wrap and grow (`height: auto` in `mailbox.port.css`), an older one keeps it at one line (`height: 2rem` in `app.css`). Both weigh the same, and the older one stands later in the built sheet, so it won. The reply had a third, heavier rule and was right. The existing test measured chips against their row only in the reply.
- **Error class:** Two rules of the same weight in two files contradict each other, and the import order decides.
- **Guard:** The one-line rule now leaves out the frames that wrap. `mail-v2-recipients.browser.test.ts` fills To, Cc and Bcc in a new message and in a reply at 390 and 1440 px, presses the subject, and compares the recipients before and after. It also presses the subject while the field gains or loses a line. No repository rule: whether two selectors meet on one element shows only in a browser.
