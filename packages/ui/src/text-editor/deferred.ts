/** What the editor loads after its first part: one file, because every further one makes the bundler split what is shared. */
export { pasteText, replayPaste } from "./paste-text";
export { changeTable, formatCells, offsetAt, pasteCells } from "./table-changes";
export { copyShown } from "./table-copy";
export { followCell, keepRest, moveEdit } from "./table-moves";
export { openTableSource } from "./table-source";
