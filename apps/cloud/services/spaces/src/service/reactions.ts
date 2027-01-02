import { sql } from "@k2b/cloud";
import { serviceAccounts } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { MAX_ITEM_REACTION_EMOJI, ReactionEmojiSchema, type SpaceItemReaction } from "../contracts";
import { publishSpaceChange, spacesLive } from "./live";
import { holderOf, holderSql, nameAccounts, type SpaceAccount, type SpaceReader } from "./people";

/** The account that reacts. */
export type ReactionActor = SpaceAccount;
/**
 * The account a summary is personalized for: `own` and the excluded reactor. Reads without a viewer carry no
 * summary at all, so a write response can never overwrite a person's summary with an impersonal one.
 */
export type ReactionViewer = SpaceReader;
type ReactionsResponse = { reactions: SpaceItemReaction[] };
/** `spaceId` is the Space whose write access the caller holds. */
type ReactionIntent = { itemId: string; spaceId: string; emoji: string; actor: ReactionActor; reader: ReactionViewer };

/**
 * Whether a row of `spaces.item_reactions r` is still a reaction that anybody sees: the reactions of a person's accounts
 * leave together with the person. Every list and every count of reactions asks this.
 */
const isShown = () => sql`(r.user_id IS NOT NULL
  OR EXISTS (SELECT 1 FROM auth.service_accounts live WHERE live.id = r.service_account_id)
  OR EXISTS (SELECT 1 FROM auth.deleted_service_accounts gone WHERE gone.id = r.service_account_id))`;

type ReactorRow = { id: string; kind: SpaceAccount["kind"]; holder: SpaceAccount };
type ReactionRow = { item_id: string; emoji: string; count: number; own: boolean; reactors: ReactorRow[] };

/**
 * One query for the whole page; only the first three other reactors enter the payload. A person and the programs with
 * all their rights count once for an emoji, also where rows from before name both.
 */
const readReactions = async (itemIds: string[], viewer: ReactionViewer, db: typeof sql = sql): Promise<ReactionRow[]> => {
  if (!itemIds.length) return [];
  const reactor = sql`COALESCE(r.user_id, r.service_account_id)`;
  const reactorKind = sql`(CASE WHEN r.user_id IS NOT NULL THEN 'user' ELSE 'service_account' END)`;
  const me = await holderOf(viewer, db);
  return db<ReactionRow[]>`
    WITH reactors AS (
      SELECT DISTINCT ON (r.item_id, r.emoji, holder.kind, holder.id) r.item_id, r.emoji, r.created_at, r.id AS position_id,
        ${reactor} AS id, ${reactorKind} AS kind, holder.kind AS holder_kind, holder.id AS holder_id,
        (holder.kind, holder.id) = (${me.kind}, ${me.id}::uuid) AS own
      FROM spaces.item_reactions r CROSS JOIN ${holderSql(reactorKind, reactor)} holder
      WHERE r.item_id IN ${db(itemIds)} AND ${isShown()}
      ORDER BY r.item_id, r.emoji, holder.kind, holder.id, r.created_at, r.id
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY item_id, emoji, own ORDER BY created_at, position_id) AS position
      FROM reactors
    )
    SELECT item_id, emoji, count(*)::int AS count, bool_or(own) AS own,
      COALESCE(jsonb_agg(jsonb_build_object('kind', kind, 'id', id, 'holder', jsonb_build_object('kind', holder_kind, 'id', holder_id))
        ORDER BY created_at, position_id) FILTER (WHERE NOT own AND position <= 3), '[]'::jsonb) AS reactors
    FROM ranked GROUP BY item_id, emoji ORDER BY min(created_at), emoji
  `;
};

/** The names take a connection of their own, so never call this in a transaction. */
const nameReactions = async (rows: readonly ReactionRow[], locale: ReactionViewer["locale"]): Promise<Map<string, SpaceItemReaction[]>> => {
  const names = await nameAccounts(
    rows.flatMap((row) => row.reactors.map(({ kind, id }) => ({ kind, id }))),
    locale,
  );
  const summaries = new Map<string, SpaceItemReaction[]>();
  let shown = 0;
  for (const { item_id, reactors, ...reaction } of rows) {
    const people = reactors.map(({ holder }) => ({ ...holder, displayName: names[shown++]!.label }));
    const summary = summaries.get(item_id) ?? [];
    summary.push({ ...reaction, people });
    summaries.set(item_id, summary);
  }
  return summaries;
};

export const getReactionsByItemIds = async (itemIds: string[], viewer: ReactionViewer): Promise<Map<string, SpaceItemReaction[]>> =>
  nameReactions(await readReactions(itemIds, viewer), viewer.locale);

export const listForItem = async (itemId: string, viewer: ReactionViewer): Promise<SpaceItemReaction[]> =>
  (await getReactionsByItemIds([itemId], viewer)).get(itemId) ?? [];

const mutate = async (
  operation: "add" | "remove",
  { itemId, spaceId, emoji, actor, reader }: ReactionIntent,
): Promise<Result<ReactionsResponse>> => {
  if (!ReactionEmojiSchema.safeParse(emoji).success) return fail(err.badInput("Expected one fully-qualified RGI emoji"));
  // A reaction belongs to the person in the browser and in every program with all their rights.
  const own = sql`(CASE WHEN user_id IS NOT NULL THEN 'user' ELSE 'service_account' END, COALESCE(user_id, service_account_id))
    IN ${serviceAccounts.ownActorsSql(actor)}`;
  const result = await sql.begin(async (tx): Promise<Result<{ changed: boolean; rows: ReactionRow[] }>> => {
    // Item first, then reactions: also compatible with comments' FOR SHARE and item.move. The Space is the one the
    // caller was authorized for; an item moved to another Space since then is not found here.
    const [item] = await tx<{ space_id: string }[]>`
      SELECT space_id FROM spaces.items WHERE id = ${itemId} AND space_id = ${spaceId} FOR NO KEY UPDATE
    `;
    if (!item) return fail(err.notFound("Item"));
    let changed: boolean;
    if (operation === "add") {
      const [existing] = await tx<{ id: string }[]>`
        SELECT id FROM spaces.item_reactions WHERE item_id = ${itemId} AND emoji = ${emoji} AND ${own}
      `;
      if (existing) return ok({ changed: false, rows: await readReactions([itemId], reader, tx) });
      const [limit] = await tx<{ count: number; present: boolean }[]>`
        SELECT count(DISTINCT r.emoji)::int AS count, COALESCE(bool_or(r.emoji = ${emoji}), false) AS present
        FROM spaces.item_reactions r WHERE r.item_id = ${itemId} AND ${isShown()}
      `;
      if (limit && !limit.present && limit.count >= MAX_ITEM_REACTION_EMOJI) {
        return fail({ code: "REACTION_LIMIT_REACHED", message: "An item can have at most 20 different emoji reactions", status: 409 });
      }
      // Timestamp after the item lock: now() predates any wait and can reorder committed emoji.
      const inserted =
        actor.kind === "user"
          ? await tx<{ id: string }[]>`
          INSERT INTO spaces.item_reactions (item_id, emoji, user_id, created_at) VALUES (${itemId}, ${emoji}, ${actor.id}, clock_timestamp())
          ON CONFLICT (item_id, emoji, user_id) WHERE user_id IS NOT NULL DO NOTHING RETURNING id`
          : await tx<{ id: string }[]>`
          INSERT INTO spaces.item_reactions (item_id, emoji, service_account_id, created_at) VALUES (${itemId}, ${emoji}, ${actor.id}, clock_timestamp())
          ON CONFLICT (item_id, emoji, service_account_id) WHERE service_account_id IS NOT NULL DO NOTHING RETURNING id`;
      changed = inserted.length > 0;
    } else {
      const deleted = await tx<{ id: string }[]>`
        DELETE FROM spaces.item_reactions WHERE item_id = ${itemId} AND emoji = ${emoji} AND ${own} RETURNING id
      `;
      changed = deleted.length > 0;
    }
    if (changed) await publishSpaceChange(tx, { type: "item.updated", spaceId: item.space_id, itemId });
    return ok({ changed, rows: await readReactions([itemId], reader, tx) });
  });
  if (!result.ok) return result;
  if (result.data.changed) spacesLive.wake();
  return ok({ reactions: (await nameReactions(result.data.rows, reader.locale)).get(itemId) ?? [] });
};

export const add = (params: ReactionIntent) => mutate("add", params);
export const remove = (params: ReactionIntent) => mutate("remove", params);
