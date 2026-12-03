import { z } from "zod";
import { rebuildImport } from "../engine/base";
import { GridsDbError } from "../engine/store";
import { checkTransferFile } from "./transfer-file";

declare const self: {
  onmessage: (event: MessageEvent<unknown>) => void;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
};
const Input = z.object({ input: z.string(), output: z.string(), maxBytes: z.number().int().positive() });
// Dedicated Bun worker: this port only receives from the thread that created it.
const workerScope = self;
workerScope.onmessage = async (event) => {
  try {
    const { input, output, maxBytes } = Input.parse(event.data);
    checkTransferFile(input);
    await rebuildImport({ input, output }, { bytes: maxBytes });
    workerScope.postMessage({ ok: true }, []);
  } catch (error) {
    workerScope.postMessage({ ok: false, code: error instanceof GridsDbError ? error.code : "import" }, []);
  }
};
