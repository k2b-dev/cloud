import type { sql } from "@k2b/cloud";
import { defineLive } from "@k2b/cloud/events";
import { logger } from "@k2b/cloud/services";
import { FilesLiveEventSchema } from "../live-events";

const log = logger("files:live");
const CURSOR_TIMEOUT_MS = 1_500;

/** Live updates, keyed by the storage: whoever reads a storage may hear that something in it changed. */
export const filesLive = defineLive({ appId: "files", event: FilesLiveEventSchema });

/** A storage came, went, was renamed, or is shared with others now. Open pages check their access at once. */
export const publishStorageChange = (tx: typeof sql, storageId: string): Promise<void> =>
  filesLive.publish(tx, { key: storageId, data: { type: "storage.changed", storageId }, access: true });

/** Where the live updates stand, read before the page that belongs to it. Null when nobody answers: the page then starts at the current place. */
export const liveCursor = async (): Promise<string | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      filesLive.cursor(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The live updates did not answer in time")), CURSOR_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    log.warn("The place of the live updates could not be read", { error });
    return null;
  } finally {
    clearTimeout(timer);
  }
};
