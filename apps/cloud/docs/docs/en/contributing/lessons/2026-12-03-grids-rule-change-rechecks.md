### A rule change checks the records it inherits

- **What happened:** Schema previews could read a missing state column when enabling finalization. Changed finalization requirements and reversal rules could overlook incompatible stored records.
- **Root cause:** Preview kept only ordinary checks, while the transactional recount omitted finalization requirements and reversal links. Changing the number field also bypassed the established sequence identity.
- **Error class:** A schema change validates new writes but incompletely validates inherited state.
- **Guard:** The shared schema-change suite covers enabling finalization, new requirements, reversal links, number-field stability and finalizing between preview and commit on SQLite and rsql. Rule-tree bounds are checked before recursive decoding.
