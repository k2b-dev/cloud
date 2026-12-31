import { z } from "zod";

/**
 * What an open page of a storage hears about a change. It names what to read again and never what it is now, so it says
 * nothing beyond what every reader of the storage may know. One value serves a whole storage: the storage itself
 * changed, such as its name or who may use it, or entries in it did.
 */
export const FilesLiveEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("entries.changed"),
    storageId: z.uuid(),
    /** Folders whose content changed. */
    folders: z.array(z.uuid()),
    /** Entries that changed themselves. A folder among them may stand in the path of an open one. */
    entries: z.array(z.uuid()),
  }),
  z.object({ type: z.literal("storage.changed"), storageId: z.uuid() }),
]);
export type FilesLiveEvent = z.infer<typeof FilesLiveEventSchema>;
