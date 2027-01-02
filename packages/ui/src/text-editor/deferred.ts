/** What the editor loads after its first part: one file, because every further one makes the bundler split what is shared. */
export { pasteText, replayPaste } from "./paste-text";
export { afterRelease, bringIntoView, changeTable, formatCells, offsetAt, pasteCells, reshapeTable } from "./table-changes";
export { copyShown, copyTable } from "./table-copy";
export { followCell, isTorn, leaveCell, moveEdit } from "./table-moves";
export { followLetters } from "./table-picture";
export { openTableSource } from "./table-source";
