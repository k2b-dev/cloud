import { sql } from "@k2b/cloud";
import { CAPABILITY_QUALIFIED_ID_MAX_LENGTH, CLOUD_RESOURCE_ID_MAX_LENGTH } from "@k2b/cloud/contracts/capabilities";
import type { SQL } from "bun";

/** What each person opened from the search: references only, never titles; the search names them at read time. */
export const migrate = async (db: SQL = sql): Promise<void> => {
  await db
    .unsafe(`
    CREATE TABLE IF NOT EXISTS auth.search_recent (
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      ref_type TEXT NOT NULL CHECK (length(ref_type) BETWEEN 3 AND ${CAPABILITY_QUALIFIED_ID_MAX_LENGTH}),
      ref_id TEXT NOT NULL CHECK (length(ref_id) BETWEEN 1 AND ${CLOUD_RESOURCE_ID_MAX_LENGTH}),
      opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, ref_type, ref_id)
    );
    CREATE INDEX IF NOT EXISTS search_recent_user_opened_idx ON auth.search_recent (user_id, opened_at DESC);
  `)
    .simple();
};
