### An upload error covered the button for sending a message

- **What happened:** With a failed upload the Send button could stay behind a floating notice until the next click timed out.
- **Root cause:** The composer marked the failed file and also placed a toast over the same corner. Attempting to send could add another notice.
- **Error class:** A transient overlay obscures a control needed to recover from an error.
- **Guard:** The Chat attachments browser tests check the inline error, hit-test Send and retry the upload on desktop and phone without waiting for a toast to leave.
