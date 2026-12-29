---
"@k2b/cloud-product": patch
---

In the check for duplicates in Contacts, the keyboard focus stands on the next pair after each answer, also after one press or tap too many. Before, a second tap could leave the focus on "Merge", so the next Enter merged a pair that nobody had looked at. The focus also stays on the pair when the list is read again, for example after a merge that was refused or after "Retry reload".
