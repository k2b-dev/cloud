---
"@k2b/cloud": minor
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

The audit log and the activity of an account or a group now say who did something and with what, such as "Anna via Backup script". An API key of an object, an agent and Code stand alone, without a person. A deleted account keeps its name in these entries, until the person it belonged to is deleted. The entry then still has the sign-in name of the person. Search and the filter by account find these entries too, and `cld accounts audit list`, `cld account activity` and the API give the same sentence. Older entries look as before. When you update, stop all applications and start Core before the others, because Core adds the columns that they write. If your applications have separate database roles, run `GRANT SELECT ON auth.deleted_service_accounts TO <role>` for each of them after the new Core has started. An installation with one shared role needs nothing.

Applications name the people and accounts of their own histories with `resolveHistoryActors` from `@k2b/cloud/server`, and show them with `@k2b/cloud/history/v2` or as plain text with `historyActorLabel`. `Avatar` and the entries of `Digest` in `@k2b/ui/v2` take a `badge`, a small symbol on the corner of the picture, and `actor` of an entry can hold emphasis.
