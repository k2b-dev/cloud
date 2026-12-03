import { Dialog } from "@k2b/ui/v2";

/**
 * v2's question alone, for code that asks rarely and loads it when it asks (`import("./mail-confirm")`): the module
 * holds nothing else, so the chunk carries only the dialog and a workspace without v2 keeps its eager code.
 */
export const confirm = Dialog.confirm;
