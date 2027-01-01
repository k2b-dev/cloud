---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** In the API of Files, `owner` of a storage no longer has `kind`, and a share no longer has `createdByKind`. A share made by a service account of the organization has `createdByServiceAccount: true` instead.

The owner of a service account and the rights it uses now decide what it gets in Files. Accounts of the organization, Code and the personal API keys of a person keep what they have today. An account of a person with rights of its own gets nothing in Files: no personal folder, no folder of a group, no storage and no template. The administration does not offer it for a storage and refuses to add it.

When the key of a program ends, its links into a machine storage, its open documents and its archives from object storage answer `403` with the new code `key_ended`. For a link or an archive, a message in English or German says that the key no longer works. A request that signs in with the ended key itself still gets `401` without a reason. Other links into the folder of a person or a group stay valid until they expire, for 300 seconds at most, as before. With a key that works the program gets a new link and continues an unfinished upload. Visitors of a public link see the same answer as before.

If a person and a program with all their rights send the same upload with the same idempotency key through the same capability, it creates one file, also when both send it at the same moment.

For developers: `PrincipalPicker` from `@k2b/cloud/access/v2` accepts `serviceAccountOwner="organization"`, which leaves the accounts of persons and objects out of the search. Code is still found by its exact handle.
