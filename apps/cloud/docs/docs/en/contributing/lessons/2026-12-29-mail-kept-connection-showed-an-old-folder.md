### A second message shortly after the first one appeared up to a minute late

- **What happened:** Mail kept its connection to the mail server after it had imported a message, with the folder still open. For the next message it asked this connection for the status of the folder, got the old state, and took the folder as unchanged. The message appeared when a later check opened a new connection (#7345).
- **Root cause:** A server may answer `STATUS` and `LIST` with `RETURN (STATUS)` for the open folder with what it last told this connection. Dovecot does so until the client sends `NOOP` or leaves the folder. RFC 3501, section 6.3.10, says not to look for new messages this way.
- **Error class:** A connection that is used again brings the state of its last use along.
- **The rule:** Refresh a folder that is still open before you read it over a used connection, in the one place that hands the connection out. Refresh with `NOOP`. Never close the folder with ImapFlow's `mailboxClose()`: it sends `CLOSE`, which removes every message that any program marked as deleted.
- **Guard:** The mail server in `imap-smtp.test.ts` ("a folder that is still open on a used connection") answers like Dovecot: it shows the open folder as it was until a refresh, and `CLOSE` removes messages marked as deleted. The tests fail without the refresh.
