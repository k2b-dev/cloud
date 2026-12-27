---
"@k2b/cloud-product": minor
---

Files: an administrator saves a whole storage to a folder with `cld filesv2 admin files get <storage>:/ <folder> --recursive` and uploads it with `admin files put <folder> <storage>:/ --recursive`, for example from the file server into object storage. Cloud compares both sides by content, and both commands continue after an interruption. `admin inventory --kind machines` lists the storage of machine accounts, and `admin directories retire` accepts it.
