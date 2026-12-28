---
"@k2b/cloud-product": minor
"@k2b/cloud": minor
---

A script can write a large text or CSV file piece by piece, for example 20,000 rows for Files, and hand it to any
application that accepts files. `core.file.sheet.rowsToCsv.v1` takes rows and `core.file.text.fromPieces.v1` takes text
from a generator. A file holds up to 50 MiB. Deploy Core, the Assistant and the runner together.
