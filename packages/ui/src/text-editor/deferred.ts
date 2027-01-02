/** What the editor loads after its first part: one file, because every further one makes the bundler split what is shared. */
export { runCommand } from "./format";
export { pasteText, replayPaste } from "./paste-text";
export { afterRelease, changeTable, formatCells, offsetAt, pasteCells, reshapeTable } from "./table-changes";
export { copyShown } from "./table-copy";
export { cutFrame, fitTable, hoverCell } from "./table-look";
export { followCell, followLetters, isTorn, leaveCell, moveEdit } from "./table-moves";
export { openTableSource } from "./table-source";
