---
"@k2b/cloud-product": minor
---

Administrators now choose how many versions of a file stay. The settings of Files have a new group "Versions" with four numbers: the last versions, days, weeks and months. A sentence below them says what the numbers mean together. They apply to every file in object storage, also to archived storage and to files in the trash. An installation that changes nothing keeps 10, 30, 0 and 12. When you save lower numbers, maintenance also removes versions of files that nobody edits, in small steps; removed versions leave the bucket after the days in "Keep deleted objects". The numbers work the same with `cld filesv2 admin configuration`, a change appears in the audit log with the old and the new numbers, and scripts that do not know them leave them as they are. A person sees in the details of a file which versions stay. Resetting the configuration of Files also sets these numbers back.
