import { sql } from "@k2b/cloud";
import { RENAMED_APPS } from "@k2b/cloud/contracts";

export const migrate = async (): Promise<void> => {
  await sql`CREATE SCHEMA IF NOT EXISTS dashboard`.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS dashboard.user_settings (
      user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      gradient TEXT NOT NULL DEFAULT 'default',
      hidden_widgets TEXT[] NOT NULL DEFAULT '{}'::text[],
      shortcuts JSONB NOT NULL DEFAULT '[]'::jsonb,
      widget_layout JSONB NOT NULL DEFAULT '{"widgets":[],"order":[]}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();

  await sql`
    ALTER TABLE dashboard.user_settings
    ADD COLUMN IF NOT EXISTS widget_layout JSONB NOT NULL DEFAULT '{"widgets":[],"order":[]}'::jsonb
  `.simple();

  // `NULL` follows the default board. The columns from before widgets had sizes stay until the page has converted
  // each person's settings into a board, once, on their next visit (see `migrateLegacyDashboardLayout`).
  await sql`ALTER TABLE dashboard.user_settings ADD COLUMN IF NOT EXISTS board JSONB`.simple();

  await sql`
    DO $$
    DECLARE
      r RECORD;
      parsed JSONB;
    BEGIN
      FOR r IN
        SELECT user_id, shortcuts #>> '{}' AS raw_shortcuts
        FROM dashboard.user_settings
        WHERE jsonb_typeof(shortcuts) = 'string'
      LOOP
        BEGIN
          parsed := r.raw_shortcuts::jsonb;
          IF jsonb_typeof(parsed) = 'array' THEN
            UPDATE dashboard.user_settings
            SET shortcuts = parsed, updated_at = now()
            WHERE user_id = r.user_id;
          END IF;
        EXCEPTION WHEN others THEN
          NULL;
        END;
      END LOOP;
    END $$;
  `.simple();

  // The parsed value of a JSON string, or NULL when the string is no JSON. Works on PostgreSQL 15, which has no
  // pg_input_is_valid.
  await sql`
    CREATE OR REPLACE FUNCTION dashboard.parse_jsonb(value text) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE STRICT AS $$
    BEGIN
      RETURN value::jsonb;
    EXCEPTION WHEN others THEN
      RETURN NULL;
    END $$
  `.simple();

  // Widgets and shortcuts of a renamed application follow it; later starts only revisit rows that still name it.
  for (const [from, to] of Object.entries(RENAMED_APPS)) await moveRenamedApp(from, to);
};

// Values may be stored as a JSON string inside jsonb; readers accept both, and a moved row is stored as plain JSON.
const moveRenamedApp = async (from: string, to: string): Promise<void> => {
  const prefix = `${from}/`;
  await sql`WITH plain AS (SELECT user_id,
      CASE WHEN jsonb_typeof(board) = 'string' THEN coalesce(dashboard.parse_jsonb(board #>> '{}'), board) ELSE board END AS board,
      CASE WHEN jsonb_typeof(shortcuts) = 'string'
        THEN coalesce(dashboard.parse_jsonb(shortcuts #>> '{}'), shortcuts) ELSE shortcuts END AS shortcuts,
      (CASE WHEN jsonb_typeof(widget_layout) = 'string'
        THEN coalesce(dashboard.parse_jsonb(widget_layout #>> '{}'), widget_layout) ELSE widget_layout END)::text AS layout
    FROM dashboard.user_settings
    WHERE board::text LIKE ${`%${prefix}%`} OR shortcuts::text LIKE ${`%${from}%`}
      OR EXISTS (SELECT 1 FROM unnest(hidden_widgets) k WHERE starts_with(k, ${prefix}))
      OR widget_layout::text LIKE ${`%${prefix}%`})
  UPDATE dashboard.user_settings u SET
    board = CASE WHEN jsonb_typeof(p.board) = 'array' THEN (SELECT coalesce(jsonb_agg(
        CASE WHEN starts_with(e.value->>'key', ${prefix})
          THEN jsonb_set(e.value, '{key}', to_jsonb(${`${to}/`} || substr(e.value->>'key', ${prefix.length + 1})))
          ELSE e.value END ORDER BY e.position), '[]'::jsonb)
      FROM jsonb_array_elements(p.board) WITH ORDINALITY e(value, position)) ELSE p.board END,
    shortcuts = CASE WHEN jsonb_typeof(p.shortcuts) = 'array' THEN (SELECT coalesce(jsonb_agg(
        CASE WHEN s.value->>'kind' = 'app' AND s.value->>'appId' = ${from}
          THEN jsonb_set(s.value, '{appId}', to_jsonb(${to}::text)) ELSE s.value END ORDER BY s.position), '[]'::jsonb)
      FROM jsonb_array_elements(p.shortcuts) WITH ORDINALITY s(value, position)) ELSE p.shortcuts END,
    hidden_widgets = ARRAY(SELECT CASE WHEN starts_with(k, ${prefix}) THEN ${`${to}/`} || substr(k, ${prefix.length + 1}) ELSE k END
      FROM unnest(u.hidden_widgets) WITH ORDINALITY h(k, position) ORDER BY position),
    widget_layout = replace(p.layout, ${`"${prefix}`}, ${`"${to}/`})::jsonb,
    updated_at = now()
    FROM plain p WHERE u.user_id = p.user_id`;
};
