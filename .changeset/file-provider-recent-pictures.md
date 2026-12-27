---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

Applications that offer files to the file chooser can now also offer their newest files, a small picture for an entry, and one short line of text, such as a sender. All three are optional: existing consumers work without a change, and so do existing providers, unless they already use one of the new names. If the entries of your application already have a field named `detail` or `thumbnailHref`, or its list input a field named `recent`, with another meaning, look at the shape of the field. With another shape than in the contract, you do not have to change anything: the application still starts and writes a warning to the log, and the field is not used. With the same shape, for example a `detail` that is a text of 1 to 255 characters, there is no warning and the field is used: its text becomes visible as the short line wherever short lines are shown. Rename such a field. In the file chooser, Mail now shows the folder "All files" first, with the attachments of all mailboxes a person can read and has not hidden, newest first. Mail builds one new index in the background after the upgrade and stays usable while it builds.
