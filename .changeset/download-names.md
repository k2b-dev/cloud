---
"@k2b/cloud": minor
"@k2b/cloud-product": patch
---

A file or a calendar with any name can be downloaded and keeps this name. Before, a file in an Assistant chat and the calendar of a Space failed when the name held a dash, "€", an emoji or letters outside Latin-1. Attachments in Spaces and Notebooks and the export of a notebook now carry the exact name too. Applications write the header with `contentDisposition` from `@k2b/cloud/server`.
