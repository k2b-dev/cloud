---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

On a slow connection, a person can read the first page of an app much sooner. The page no longer waits for all styles of Cloud: the server sends the rules that the page needs inside the page, and the complete styles load after that, before the scripts. The page appears once, when its visible part has arrived, so nothing in it moves. Later visits stay as they are. Every app gets this when it is built with this version, without a change to its code. An app built with an older version looks and works as before. If you copy the build output into an image file by file, copy `dist/first-styles.json` too; without it, the pages of the app wait for the complete styles as before.
