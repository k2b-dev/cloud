import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { generateCodeSdk } from "@k2b/cloud/code";
import { z } from "zod";

// A declarative fixture with the names of Core's queries; Core itself is not part of the runner image.
const name = z.string().describe("Fixture name.");
const ticket = z.string().describe("Fixture ticket.");
const query = {
  title: "Create a file",
  description: "A fixture query.",
  openWorld: false,
  data: z.null(),
  stream: { direction: "read" as const, maxBytes: 50 * 1024 * 1024, read: async () => new Response() },
  run: () => {
    throw new Error("real_provider_must_never_run");
  },
};
export const piecesSdk = (mode: "personal" | "code_run") =>
  generateCodeSdk(
    [
      compileCapabilityManifest("core", {
        protocolVersion: 2,
        queries: {
          "file.text.from-pieces.v1": {
            ...query,
            input: z.strictObject({ name, mediaType: z.string().describe("Fixture type."), pieces: ticket }),
          },
          "file.sheet.rows-to-csv.v1": {
            ...query,
            input: z.strictObject({
              name,
              rows: ticket,
              delimiter: z.string().optional().describe("Fixture separator."),
              bom: z.boolean().optional().describe("Fixture mark."),
            }),
          },
        },
      }),
    ],
    { mode },
  );

export const LARGE_FILE_BYTES = 40 * 1024 * 1024;
/** Pieces of an odd size, so that characters and chunks meet on many different borders. Every piece differs. */
export const largePieces = `function* largePieces() {
  let left = ${LARGE_FILE_BYTES};
  for (let index = 0; left > 0; index++) {
    const piece = (index + ";Grüße 😀;" + "x".repeat(9973) + "\\r\\n");
    const size = new TextEncoder().encode(piece).length;
    if (size > left) { yield "y".repeat(left); return; }
    left -= size;
    yield piece;
  }
}`;
export const CHAT_PIECES_SOURCE = `
import { core } from "@sdk";
${largePieces}
export default async () => {
  const file = await core.file.text.fromPieces.v1({ name: "large.txt", mediaType: "text/plain", pieces: largePieces() });
  return { name: file.name, size: file.size };
}`;

/** An ordinary wide table near the limit of a file, read page by page. Its many small values fill the memory of a script. */
export const widePages = `async function* widePages() {
  let page = [];
  for (let row = 1; row <= 115_000; row++) {
    const cells = {};
    for (let column = 0; column < 40; column++)
      cells["column_" + column] = column % 4 === 0 ? row * 7 + column : column % 4 === 1 ? row / 8 : column % 4 === 2 ? "Grüße " + (row + column) : "article-" + row;
    page.push(cells);
    if (page.length === 500) {
      yield* page;
      page = [];
    }
  }
}`;
export const CHAT_CSV_SOURCE = `// @ts-nocheck
import { core } from "@sdk";
${widePages}
export default async () => {
  const file = await core.file.sheet.rowsToCsv.v1({ name: "wide.csv", rows: widePages() });
  return { name: file.name, size: file.size };
}`;
