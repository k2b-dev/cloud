import { z } from "zod";
import { rebuildImport } from "../engine/base";
import { GridsDbError } from "../engine/store";
import { checkTransferFile } from "./transfer-file";

const Input = z.object({ input: z.string(), output: z.string(), maxBytes: z.number().int().positive() });
// Dedicated subprocess: the parent supplies only paths and a finite storage budget, never Cloud credentials.
try {
  const { input, output, maxBytes } = Input.parse(JSON.parse(process.argv[2] ?? ""));
  checkTransferFile(input);
  const { schema, records, searchRecords } = await rebuildImport({ input, output }, { bytes: maxBytes });
  console.log(JSON.stringify({ ok: true, tables: schema.tables.length, records, searchRecords }));
} catch (error) {
  const mismatch = error instanceof GridsDbError && error.details?.record && error.details.field && error.details.list;
  console.log(
    JSON.stringify({
      ok: false,
      code: mismatch ? "sum_mismatch" : error instanceof GridsDbError ? error.code : "import",
      ...(mismatch && error instanceof GridsDbError ? { details: error.details } : {}),
    }),
  );
}
