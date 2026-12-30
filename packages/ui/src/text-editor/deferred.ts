/** What the editor loads after its first part: one file, because every further one makes the bundler split what is shared. */
export { pasteText } from "./paste-text";
export { changeTable, formatCells, pasteCells } from "./table-changes";
export { copyShown } from "./table-copy";
export { openTableSource } from "./table-source";
