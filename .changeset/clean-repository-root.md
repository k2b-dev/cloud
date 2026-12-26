---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

Cloud's shared stylesheet is now built directly from `packages/cloud/src/styles/global.css`. The file `styles.css` at the top of the repository, which only pointed there, is gone. Cloud looks the same as before. If you build Cloud from the repository with a Dockerfile of your own, remove the line that copies `styles.css`, and copy `tests/fixtures/*/package.json` instead of `fixtures/*/package.json`.
