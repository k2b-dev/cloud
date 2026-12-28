---
"@k2b/cloud-product": patch
---

Files stores what people type in office documents, no matter how many documents are open or stored at the same time. Before, all documents together had 20 requests in a minute; after that, documents did not open, and text typed just before closing could be lost. Uploads to object storage no longer share such a limit either: a file of 1 GiB failed on a fast line, and many small files waited a minute after every few files.
