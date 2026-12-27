---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

Applications that offer files to the file chooser can now also offer their newest files, a small picture for an entry, and one short line of text, such as a sender. All three are optional: existing providers and consumers work without a change. An application whose entries already have a field named `detail` or `thumbnailHref` with another meaning still starts. It writes a warning to the log, and the file chooser leaves that field out. In the file chooser, Mail now shows the folder "All files" first, with the attachments of all mailboxes a person can read and has not hidden, newest first. Mail builds one new index in the background after the upgrade and stays usable while it builds.
