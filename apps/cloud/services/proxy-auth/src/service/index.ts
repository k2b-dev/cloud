import { sql } from "@k2b/cloud";
import { audit, toPgUuidArray } from "@k2b/cloud/services";
import { err, fail, ok, type PageParams, type Paginated, paginate } from "@k2b/stdlib";
import type { CreateProxyAuthClient, ProxyAuthAllowedGroup, ProxyAuthClient, UpdateProxyAuthClient } from "@/contracts";

type Db = typeof sql;

type ClientRow = {
  id: string;
  name: string;
  client_id: string;
  description: string | null;
  created_at: string | Date;
  allowed_groups: ProxyAuthAllowedGroup[];
};

/**
 * Normalizes unknown throw values into a stable error message string.
 */
const toErrorMessage = (error: unknown, fallback: string) => {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
};

/**
 * Converts one joined proxy-auth client row into the `ProxyAuthClient` DTO.
 */
const mapRow = (row: ClientRow): ProxyAuthClient => ({
  id: row.id,
  name: row.name,
  clientId: row.client_id,
  description: row.description,
  allowedGroups: row.allowed_groups ?? [],
  createdAt: new Date(row.created_at).toISOString(),
});

/** Search before paging. A matching group qualifies the client, but all its groups belong in the row. */
const list = async (config?: { pagination?: PageParams; filter?: { query?: string } }): Promise<Paginated<ProxyAuthClient>> => {
  const { page, perPage, offset } = paginate(config?.pagination);
  const search = config?.filter?.query?.trim();
  const matches = search
    ? sql`
    strpos(lower(c.name), lower(${search})) > 0
    OR strpos(lower(c.client_id), lower(${search})) > 0
    OR strpos(lower(c.description), lower(${search})) > 0
    OR EXISTS (
      SELECT 1 FROM proxy_auth.client_groups cg JOIN auth.groups g ON g.id=cg.group_id
      WHERE cg.client_id=c.id AND strpos(lower(g.name), lower(${search})) > 0
    )`
    : sql`TRUE`;
  // Unpaged HTTP and CLI reads keep their name order. The admin list puts blocked clients first.
  const order = config?.pagination
    ? sql`EXISTS (SELECT 1 FROM proxy_auth.client_groups cg WHERE cg.client_id=c.id), lower(c.name), c.id`
    : sql`c.name`;
  const limit = config?.pagination ? sql`LIMIT ${perPage} OFFSET ${offset}` : sql``;
  const [result] = await sql<{ total: number; items: ClientRow[] }[]>`
    WITH matching AS (
      SELECT c.id, c.name FROM proxy_auth.clients c WHERE ${matches}
    ), batch AS (
      SELECT c.id, row_number() OVER (ORDER BY ${order}) AS position
      FROM matching c ORDER BY position ${limit}
    )
    SELECT (SELECT count(*)::int FROM matching) AS total,
      COALESCE(json_agg(row_data ORDER BY batch.position),'[]'::json) AS items
    FROM batch
    JOIN LATERAL (
      SELECT c.id,c.name,c.client_id,c.description,c.created_at,
        COALESCE((
          SELECT json_agg(json_build_object('id',g.id,'name',g.name,'provider',g.provider) ORDER BY g.name,g.id)
          FROM proxy_auth.client_groups cg JOIN auth.groups g ON g.id=cg.group_id WHERE cg.client_id=c.id
        ),'[]'::json) AS allowed_groups
      FROM proxy_auth.clients c WHERE c.id=batch.id
    ) row_data ON true
  `;
  const { items, total } = result!;
  return {
    items: items.map(mapRow),
    total,
    page,
    perPage: config?.pagination ? perPage : total,
    hasNext: Boolean(config?.pagination) && offset + perPage < total,
  };
};

/** These figures describe the directory even when search or a deep link hides its first rows. */
const summary = async () => {
  const [figures] = await sql<{ total: number; withoutGroups: number; firstBlocked: string | null; groupsInUse: number }[]>`
    WITH clients AS (
      SELECT c.name,c.id,NOT EXISTS (SELECT 1 FROM proxy_auth.client_groups cg WHERE cg.client_id=c.id) AS blocked
      FROM proxy_auth.clients c
    )
    SELECT count(*)::int AS total,
      (count(*) FILTER (WHERE blocked))::int AS "withoutGroups",
      (SELECT name FROM clients WHERE blocked ORDER BY lower(name),id LIMIT 1) AS "firstBlocked",
      (SELECT count(DISTINCT group_id)::int FROM proxy_auth.client_groups) AS "groupsInUse"
    FROM clients
  `;
  return figures!;
};

/**
 * Loads a proxy-auth client by internal id including allowed group links.
 */
const get = async (config: { id: string }): Promise<ProxyAuthClient | null> => {
  const rows = await sql`
    SELECT c.*,
      COALESCE(
        json_agg(
          json_build_object(
            'id', g.id,
            'name', g.name,
            'provider', g.provider
          )
          ORDER BY g.name
        ) FILTER (WHERE cg.group_id IS NOT NULL),
        '[]'::json
      ) as allowed_groups
    FROM proxy_auth.clients c
    LEFT JOIN proxy_auth.client_groups cg ON c.id = cg.client_id
    LEFT JOIN auth.groups g ON cg.group_id = g.id
    WHERE c.id = ${config.id}
    GROUP BY c.id
  `;
  return rows.length > 0 ? mapRow(rows[0] as ClientRow) : null;
};

/**
 * Loads a proxy-auth client by external `client_id` used in verify URLs.
 */
const getByClientId = async (config: { clientId: string }): Promise<ProxyAuthClient | null> => {
  const rows = await sql`
    SELECT c.*,
      COALESCE(
        json_agg(
          json_build_object(
            'id', g.id,
            'name', g.name,
            'provider', g.provider
          )
          ORDER BY g.name
        ) FILTER (WHERE cg.group_id IS NOT NULL),
        '[]'::json
      ) as allowed_groups
    FROM proxy_auth.clients c
    LEFT JOIN proxy_auth.client_groups cg ON c.id = cg.client_id
    LEFT JOIN auth.groups g ON cg.group_id = g.id
    WHERE c.client_id = ${config.clientId}
    GROUP BY c.id
  `;
  return rows.length > 0 ? mapRow(rows[0] as ClientRow) : null;
};

const validateGroupIds = async (db: Db, groupIds: string[]) => {
  const rows = await db<{ id: string }[]>`
    SELECT id
    FROM auth.groups
    WHERE id = ANY(${toPgUuidArray(groupIds)}::uuid[])
  `;
  if (rows.length !== groupIds.length) {
    return fail(err.badInput("One or more allowed groups do not exist."));
  }
  return ok();
};

const replaceAllowedGroups = async (db: Db, clientId: string, groupIds: string[]) => {
  const validation = await validateGroupIds(db, groupIds);
  if (!validation.ok) return validation;

  await db`DELETE FROM proxy_auth.client_groups WHERE client_id = ${clientId}::uuid`;
  for (const groupId of groupIds) {
    await db`
      INSERT INTO proxy_auth.client_groups (client_id, group_id)
      VALUES (${clientId}::uuid, ${groupId}::uuid)
    `;
  }
  return ok();
};

/**
 * Creates a proxy-auth client and persists its allowed-group links.
 */
const create = async (config: { data: CreateProxyAuthClient; createdBy: string }) => {
  const { data, createdBy } = config;

  try {
    const result = await sql.begin(async (tx) => {
      const groups = await validateGroupIds(tx, data.allowedGroupIds);
      if (!groups.ok) return groups;

      const rows = await tx`
      INSERT INTO proxy_auth.clients (name, description, created_by)
      VALUES (${data.name}, ${data.description ?? null}, ${createdBy})
      RETURNING *
    `;
      const client = rows[0]!;

      for (const groupId of data.allowedGroupIds) {
        await tx`
        INSERT INTO proxy_auth.client_groups (client_id, group_id)
        VALUES (${client.id}, ${groupId})
      `;
      }

      await audit.record(
        {
          action: "proxy_auth.client.create",
          outcome: "allowed",
          actor: { userId: createdBy },
          target: { type: "proxy_auth_client", id: String(client.id) },
        },
        tx,
      );
      return ok(client.id as string);
    });
    if (!result.ok) return result;

    const client = await get({ id: result.data });
    if (!client) return fail(err.internal("Failed to load created client."));
    return ok(client);
  } catch (error: unknown) {
    const message = toErrorMessage(error, "Failed to create client.");
    if (message.includes("unique") || (error as { code?: string })?.code === "23505") {
      return fail(err.badInput("A client with this name already exists."));
    }
    return fail(err.internal(message));
  }
};

/**
 * Updates mutable client fields and replaces allowed-group links when provided.
 */
const update = async (config: { id: string; data: UpdateProxyAuthClient; actorId?: string }) => {
  const { id, data } = config;

  try {
    return await sql.begin(async (tx) => {
      const existing = await tx`SELECT id FROM proxy_auth.clients WHERE id = ${id}::uuid`;
      if (existing.length === 0) {
        return fail(err.notFound("Client"));
      }

      if (data.allowedGroupIds) {
        const groups = await replaceAllowedGroups(tx, id, data.allowedGroupIds);
        if (!groups.ok) return groups;
      }

      if (data.description !== undefined) {
        await tx`UPDATE proxy_auth.clients SET description = ${data.description} WHERE id = ${id}::uuid`;
      }

      if (config.actorId)
        await audit.record(
          {
            action: "proxy_auth.client.update",
            outcome: "allowed",
            actor: { userId: config.actorId },
            target: { type: "proxy_auth_client", id },
          },
          tx,
        );
      return ok();
    });
  } catch (error: unknown) {
    return fail(err.internal(toErrorMessage(error, "Failed to update client.")));
  }
};

/**
 * Deletes one proxy-auth client by UUID and returns `NOT_FOUND` when missing.
 */
const remove = async (config: { id: string; actorId?: string }) => {
  try {
    return await sql.begin(async (tx) => {
      const rows = await tx`DELETE FROM proxy_auth.clients WHERE id = ${config.id}::uuid RETURNING id`;
      if (rows.length === 0) return fail(err.notFound("Client"));
      if (config.actorId)
        await audit.record(
          {
            action: "proxy_auth.client.delete",
            outcome: "allowed",
            actor: { userId: config.actorId },
            target: { type: "proxy_auth_client", id: config.id },
          },
          tx,
        );
      return ok();
    });
  } catch (error: unknown) {
    return fail(err.internal(toErrorMessage(error, "Failed to delete client.")));
  }
};

export const proxyAuthService = {
  client: {
    list,
    summary,
    get,
    getByClientId,
    create,
    update,
    remove,
  },
};

export type ProxyAuthService = typeof proxyAuthService;
