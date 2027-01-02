---
"@k2b/cloud-product": minor
---

A program with all rights of a person, such as one with a personal API key, finds recipients for an access list with the query `core.entities.search`, in the same order and on the same pages as the person. It finds the account of Code for a Skill or a Project that the person manages, too. Its sign-in still limits it, and an account with rights of its own finds nobody. An OAuth sign-in with which an administrator removes an offline app from the list, or finds the account of Code for a Skill or a Project, should have `read` and `write`, or `admin`. An API key with scopes needs `write` or `admin`. OAuth clients of the organization, of objects and of apps keep their account, their scopes and their tokens.
