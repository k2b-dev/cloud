/** What the editor loads after its first part: one file, because every further one makes the bundler split what is shared. */
export { pasteText, replayPaste } from "./paste-text";
export { afterRelease, changeTable, formatCells, offsetAt, pasteCells, reshapeTable } from "./table-changes";
export { copyShown, copyTable } from "./table-copy";
export { attachFormula, pointByKey, pressFormula } from "./table-formula";
export { attachLine, lineRoom } from "./table-line";
export { cutFrame, fitTable, hoverCell, showColumn } from "./table-look";
export { followCell, followLetters, isTorn, leaveCell, moveEdit } from "./table-moves";
export { openTableSource } from "./table-source";
