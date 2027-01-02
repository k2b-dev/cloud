---
title: Shared text table actions
navTitle: Shared text table actions
section: Data
order: 431
description: Plan anchored table actions and undo them safely against shared text.
tags: [data, text, collaboration, sync, yjs]
updated: 2026-12-12
---

# Shared text table actions

Continue from [Shared text documents](/en/docs/data/shared-text-documents).

## Plan table actions and undo them safely

`captureTableAction(ytext, action, target)` captures structural character
identities synchronously in the browser. Send the resulting `TableActionIntent`
with byte arrays encoded by the application's transport. After authorization,
reconstruct the current Y.Text and call `planTableAction(ytext, intent, maxLength)`
inside `documents.change`. Planning derives the current row and column from
surviving anchors. A deleted or replaced target raises `TableActionRejectedError`;
a table expansion beyond the text budget raises `TableActionLimitError` before
allocating the expanded grid. Some omitted outer boundaries cannot be anchored;
these actions reject rather than choosing an adjacent cell.

For return focus, capture the selection with `captureTableFocus`. At the
authorized planning head, call `prepareTableActionFocus` with that witness and
the action. Apply the actual published receipt to a copy of that head, then
call the returned function to capture the resulting cell's identities. Send
those witnesses with the application response. After the live stream covers
the receipt, `resolveTableFocus` resolves them against the browser's current
document; a deleted target returns `null`. A speculative execution has different
inserted identities and cannot supply the focus witnesses.

Pass an `actionId` to `change` to receive the same ID and exact update bytes in
its log event and result receipt. The event also records the server's structural
provenance in the existing retained log. A `persistFailed` result can still
contain an accepted receipt. Do not publish again because the snapshot failed.

After authorizing the current document, call `documents.inverse(docId, {
actor, actionId, receiptCursor, restoreRevision, maxLength, context?, signal?,
validate? })` to reverse one of that actor's structural actions. `receiptCursor`
identifies its retained event. The service checks the actor, document revision,
surviving targets and publication head. An expired receipt or changed target
rejects without changing content. Redo reverses the receipt produced by Undo.

When the document, or at least the table, reads again as the action left it, the
inverse puts back exactly the text from before. For one person alone this holds
for any sequence of table actions and typing: undoing everything gives the first
text, and redoing everything the last one. The rules below apply when somebody
else has changed the table since.

An alignment inverse also checks later retained actions on its original column.
Another actor's accepted alignment remains authoritative, even if subsequent
formatting returned the column to the same visible value. Alignment of a
different column and independent row insertion do not block the inverse.
If the required retained interval is unavailable, the inverse refuses to run.

Undo retains an inserted column when other edits depend on it, including
input (including whitespace) or alignment. Their text and alignment keep the original column target.
The receipt records this result so the browser can explain why the column
remains. If restoring a removed column would retarget rows accepted since
Undo, Redo rejects without changing the canonical document. Ordinary typing
continues to use the supplied Yjs UndoManager. Native Undo/Redo refuses to
restore input into a row or column whose identities were removed or reassigned
by a structural action; it leaves the document and history step unchanged.
It also checks the projected text grammar: surviving delimiter identities alone
do not prove that another writer's text will remain in its original cell.
The controller follows identities restored by its own native reversals, so
independent ordinary input steps remain undoable.

A step that cannot be reversed stays in the history, and the next call reaches
the step before it. When only such steps are left, they get another try. Throw
`TableActionRejectedError` in the inverse handler when the server rejected the
target. After any other error the next call tries the same step again.

The browser entry point exports `createSharedTextActionHistory(doc,
undoManager, onChange?, onRetainedColumn?, synced?)`. Register an authorized inverse
request handler with `setInverseHandler(handler)`. Return `true` from `synced` when the
server has every own letter. The undo of a table action waits up to three seconds for that. Route toolbar buttons,
keyboard shortcuts and native history events through the controller's `undo()`
and `redo()`, and use `canUndo()` and `canRedo()` for availability.
Each call is a step of its own, also when it comes before the answer to the call before.
A failure ends the calls that wait behind it. `isBusy()` is `true` until all of them have
ended.

Call `begin(actionId)` before a new structural request and apply incoming
events through `apply(bytes, actionId?, cursor?, retained?)` in log order.
A matching structural receipt requires its retained cursor. Await the returned
`applied` promise. Server actions remain separate history steps; their updates
must not enter the native typing UndoManager. An HTTP receipt alone does not
cover preceding log events. Cancel a known rejection with `cancel(error)`;
preserve uncertainty and reconcile an unknown outcome before retrying.
Dispose the controller when the editor closes.

## Keep formulas on their cells

An application whose tables have formulas passes `moveTableFormulas` from
`@k2b/editor/formula-references` as the fourth argument of `planTableAction`.
The plan then also contains the edits in the formulas, so one receipt covers
the rows or columns and their addresses. Pass the same function as
`moveFormulas` to `documents.inverse`. Undo then writes the addresses back. When
somebody has rewritten a formula since, so that Undo would take a row or column
out of its range or leave `#REF!` behind, it rejects and changes nothing.

Without the function the text of the other cells stays as it is. Use it only
where the table shows results: a text such as `=B2` in a plain message is
somebody's words.
