# Frozen capability contracts

Provider conformance uses these manifests with
`assertCapabilityManifestEvolution(previous, current)`. Preserve the previous
contract; do not regenerate fixtures to silence a failure.

Before Code R1 makes the SDK public, the approved SDK contract deliberately
hides Mail's `conversation.status.update` and `.update.batch` aliases with
`code: false`. The canonical SDK paths are `conversation.status.set` and
`.set.batch`. Both aliases remain in the capability manifest with their original
inputs, results and execution behavior.

For this pre-R1 change, the frozen Mail fixture's single-operation alias gained
only `code: false`. Its operation `schemaHash` and enclosing `manifestHash` were
recomputed with the platform's `capabilityHash`. No other fixture fields changed.
The older fixture has no batch alias; provider conformance separately verifies
both current aliases and their SDK omissions. No RPC schema, capability ID, or
compatibility assertion changed. This exception does not allow resetting
published contracts after R1.

The Grids cutover (the old Grids switched off, `feat(grids)!`) is an approved
breaking change: the old Grids' types, queries and actions are gone without a
compatibility path. Its fixture was replaced by the manifest of the new Grids
(`base`, the `base.*`, `record.*`, `records.list` and `file.upload`
capabilities and `base.search`), without the preview's `v2` prefix, which the
same cutover removes. From then on the usual
rule holds again.

The approved Mail cutover replaces only the `conversation.comment.create`
Action with `conversation.note.create` and recomputes the manifest hash.
The separate summary writer was never in this baseline. Both creation paths
are gone from HTTP capabilities and Code. Previous grants do not confer
access to the new Action. Other frozen operations are unchanged.
