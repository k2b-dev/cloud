import { sql } from "@k2b/cloud";
import type { LiveViewer } from "@k2b/cloud/events";
import { actorCredentialScopeCeiling, getEffectivePermissions } from "@k2b/cloud/server";
import { serviceAccountUsesOwnGrants } from "@k2b/cloud/services";
import { z } from "zod";
import { canonicalId, FILES_APP_ID } from "../permissions";
import { callerEntries } from "./access";

/** The same as `requireCaller` for a request: whether the account and its credential may read anything in Files. */
const mayUse = ({ actor }: LiveViewer) =>
  (actor.kind === "user" || actor.delegatedUser !== null || serviceAccountUsesOwnGrants(actor.serviceAccount.kind)) &&
  actorCredentialScopeCeiling(actor, FILES_APP_ID) !== "none";

/** The viewers who may read a storage now, decided by its access list like every request. A deleted storage has no page. */
const readers = async (storageId: string, viewers: readonly LiveViewer[]): Promise<ReadonlySet<string>> => {
  const admitted = viewers.filter(mayUse);
  if (admitted.length === 0) return new Set();
  const levels = await getEffectivePermissions({
    accessIds: sql`
      SELECT link.access_id FROM files.storage_access link
      JOIN files.storages storage ON storage.id = link.storage_id
      WHERE link.storage_id = ${canonicalId(storageId)}::uuid AND storage.deleted_at IS NULL`,
    subjects: admitted.map((viewer) => viewer.accessSubject),
  });
  return new Set(admitted.flatMap((viewer, position) => ((levels[position] ?? "none") === "none" ? [] : [viewer.id])));
};

/** `storage` follows one storage and ends when it is gone for the viewer. `all` follows every storage the viewer can read. */
export const filesLiveChannels = {
  storage: {
    scope: z.object({ storageId: z.uuid() }).strict(),
    keys: async ({ storageId }: { storageId: string }) => [canonicalId(storageId)],
    authorize: readers,
  },
  all: {
    scope: z.object({}).strict(),
    collection: true as const,
    keys: async (_scope: unknown, viewer: LiveViewer) => {
      if (!mayUse(viewer)) return [];
      const rows = await sql<{ id: string }[]>`
        SELECT DISTINCT storage.id FROM auth.access entry
        JOIN files.storage_access link ON link.access_id = entry.id
        JOIN files.storages storage ON storage.id = link.storage_id AND storage.deleted_at IS NULL
        WHERE ${callerEntries(viewer.accessSubject)}`;
      return rows.map((row) => row.id);
    },
    authorize: readers,
  },
};
