import { z } from "zod";
import { rebuildImport } from "../engine/base";
import { GridsDbError } from "../engine/store";
import { checkTransferFile } from "./transfer-file";

declare const self: {
  onmessage: (event: MessageEvent<unknown>) => void;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
};
const Input = z.object({ file: z.instanceof(Uint8Array), maxBytes: z.number().int().positive() });
// Dedicated Bun worker: this port only receives from the thread that created it.
const workerScope = self;
workerScope.onmessage = async (event) => {
  try {
    const { file, maxBytes } = Input.parse(event.data);
    checkTransferFile(file);
    const rebuilt = await rebuildImport(file, { bytes: maxBytes });
    if (!(rebuilt.file.buffer instanceof ArrayBuffer)) throw new Error("The rebuilt file needs a transferable buffer.");
    workerScope.postMessage({ ok: true, file: rebuilt.file }, [rebuilt.file.buffer]);
  } catch (error) {
    workerScope.postMessage({ ok: false, code: error instanceof GridsDbError ? error.code : "import" }, []);
  }
};
