import { z } from "zod";

/**
 * Where a browser says its update came from: the editor (`typing`), its undo history (`undo`), a write of the page that
 * does not go through the editor (`page`), or input it sends again once it is connected (`replay`).
 */
export const SharedTextUpdateSourceSchema = z.enum(["typing", "undo", "page", "replay"]);
export type SharedTextUpdateSource = z.infer<typeof SharedTextUpdateSourceSchema>;
