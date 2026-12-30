/**
 * What a server needs to read what a text shows, without the previews of `./markdown`: those are Solid components, which a
 * process without the server-rendering build cannot load.
 */
export type { DrawnPart } from "./_lib/html-widget";
export { textPieces } from "./_lib/text-piece";
export { dataBlocksExtension } from "./data-blocks";
export { drawnParts } from "./drawn-parts";
export { imageExtension, linkedPicturesExtension } from "./images";
export { infoBlocksExtension } from "./info-blocks";
export { katexExtension } from "./katex";
export { linksExtension } from "./links";
export { listsExtension } from "./lists";
export { createNotebookTablePresentation } from "./shared-tables";
export { staticState, staticTables } from "./static-view";
