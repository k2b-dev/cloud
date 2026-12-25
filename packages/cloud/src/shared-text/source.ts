import { z } from "zod";

/**
 * Where a browser says its update came from: keys in the text (`typing`), its undo history (`undo`), the page itself,
 * such as an inserted signature (`page`), or input it sends again once it is connected (`replay`).
 */
export const SharedTextUpdateSourceSchema = z.enum(["typing", "undo", "page", "replay"]);
export type SharedTextUpdateSource = z.infer<typeof SharedTextUpdateSourceSchema>;
