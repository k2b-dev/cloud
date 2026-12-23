import { bindings } from "../src/data/bases";
import { storageLocationKey } from "../src/service/s3-root";

/** The key an administrator sees for a storage. Deleting for good by name sends it back. */
export const shownKey = async (config: { url: string }, root: string, path: string): Promise<string> =>
  storageLocationKey(config, root, path, (await bindings.path(root, path))?.id);
