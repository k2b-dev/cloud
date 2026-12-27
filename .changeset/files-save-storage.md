---
"@k2b/cloud-product": minor
---

Files: an administrator saves a whole storage to a folder with `cld filesv2 admin files get <storage>:/ <folder> --recursive`, for example before an update. Files and folders keep their dates, and the folder gets a list with the path, size and SHA-256 of every file. The command continues after an interruption and names everything it could not save. `admin inventory --kind machines` lists the storage of machine accounts, which administrators can now read but not change. The history names the administrator for every file.
