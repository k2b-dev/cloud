import { sql } from "@k2b/cloud";
import { type AccessSubject, buildAccessPrincipalCondition, err, fail, ok, type RequestActor, type Result } from "@k2b/cloud/server";
import { escapeLikePattern, isUniqueViolation, requestPublicHttps, secrets, toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { addColumns, createIndexes } from "@k2b/cloud/services/migration-ddl";
import { createPgOutbox } from "@k2b/cloud/services/outbox";

type InventoryItem = {
  id: string;
  name: string;
  quantity: number;
  labels: string[];
  metadata: Record<string, unknown> | null;
  createdAt: string;
};

type DbInventoryItem = {
  id: string;
  name: string;
  quantity: number;
  labels: string[] | null;
  metadata: unknown;
  created_at: Date | string;
};

const mapJsonRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const mapInventoryItem = (row: DbInventoryItem): InventoryItem => ({
  id: row.id,
  name: row.name,
  quantity: row.quantity,
  labels: row.labels ?? [],
  metadata: mapJsonRecord(row.metadata),
  createdAt: new Date(row.created_at).toISOString(),
});

export const migrateInventory = async (): Promise<void> => {
  await sql`CREATE SCHEMA IF NOT EXISTS inventory`.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS inventory.items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      quantity INT NOT NULL DEFAULT 0 CHECK (quantity >= 0),
      labels TEXT[] NOT NULL DEFAULT '{}'::text[],
      metadata JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (name)
    )
  `.simple();

  await createIndexes(sql, "inventory.items", [{ name: "inventory_items_created_at", definition: "(created_at DESC, id)" }]);

  await addColumns(sql, "inventory.items", {
    description: "TEXT",
    archived: "BOOLEAN NOT NULL DEFAULT false",
  });

  await sql`
    CREATE TABLE IF NOT EXISTS inventory.item_access (
      item_id UUID NOT NULL
        REFERENCES inventory.items(id) ON DELETE CASCADE,
      access_id UUID NOT NULL
        REFERENCES auth.access(id) ON DELETE CASCADE,
      PRIMARY KEY (item_id, access_id)
    )
  `.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS inventory.stock_movements (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id UUID NOT NULL
        REFERENCES inventory.items(id) ON DELETE CASCADE,
      delta INT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS inventory.stock_reports (
      seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
      item_id UUID NOT NULL,
      delta INT NOT NULL,
      attempts INT NOT NULL DEFAULT 0,
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      claimed_until TIMESTAMPTZ,
      last_error TEXT
    )
  `.simple();

  await sql`
    CREATE INDEX IF NOT EXISTS inventory_stock_reports_busy
    ON inventory.stock_reports (item_id)
    WHERE claimed_until IS NOT NULL OR attempts > 0
  `.simple();

  await sql`
    CREATE TABLE IF NOT EXISTS inventory.integration_credentials (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      value_encrypted TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
};

export const listInventoryItems = async (input: {
  search?: string;
  ids?: string[];
  labels?: string[];
  sort: "name" | "quantity";
  direction: "asc" | "desc";
  limit: number;
  offset: number;
  actor: RequestActor;
  accessSubject: AccessSubject;
}): Promise<Result<InventoryItem[]>> => {
  if (input.actor.kind === "service_account" && input.actor.delegatedUser === null) {
    return fail(err.forbidden("Resource credentials cannot list items"));
  }

  const search = input.search?.trim();
  const pattern = search ? `%${escapeLikePattern(search.toLowerCase())}%` : null;
  const ids = toPgUuidArray(input.ids);
  const labels = toPgTextArray(input.labels);
  const orderBy = input.sort === "quantity" ? sql`i.quantity` : sql`LOWER(i.name)`;
  const direction = input.direction === "desc" ? sql`DESC` : sql`ASC`;
  const principal = buildAccessPrincipalCondition({
    subject: input.accessSubject,
    columns: {
      userId: sql`a.user_id`,
      groupId: sql`a.group_id`,
      serviceAccountId: sql`a.service_account_id`,
      authenticatedOnly: sql`a.authenticated_only`,
      basisId: sql`a.basis_id`,
      basisInherited: sql`a.basis_inherited`,
      // Accounts without a person are refused above. A query that lets them in passes the level of the entry here, and reads
      // it only with `buildAccessPrincipalPermission()`.
      permission: null,
    },
  });

  const rows = await sql<DbInventoryItem[]>`
    SELECT
      i.id,
      i.name,
      i.quantity,
      i.labels,
      i.metadata,
      i.created_at
    FROM inventory.items i
    WHERE (
      ${pattern}::text IS NULL
      OR LOWER(i.name) LIKE ${pattern} ESCAPE '\'
    )
      AND (
        ${input.ids?.length ?? 0} = 0
        OR i.id = ANY(${ids}::uuid[])
      )
      AND (
        ${input.labels?.length ?? 0} = 0
        OR i.labels && ${labels}::text[]
      )
      AND EXISTS (
        SELECT 1
        FROM inventory.item_access ia
        JOIN auth.access a ON a.id = ia.access_id
        WHERE ia.item_id = i.id
          AND ${principal}
          AND a.permission IN ('read', 'write', 'admin')
      )
    ORDER BY ${orderBy} ${direction}, i.id
    LIMIT ${input.limit}
    OFFSET ${input.offset}
  `;

  return ok(rows.map(mapInventoryItem));
};

export const createInventoryItem = async (input: { name: string; quantity: number }): Promise<Result<InventoryItem>> => {
  try {
    const [row] = await sql<DbInventoryItem[]>`
      INSERT INTO inventory.items (name, quantity)
      VALUES (${input.name}, ${input.quantity})
      RETURNING id, name, quantity, labels, metadata, created_at
    `;

    return row ? ok(mapInventoryItem(row)) : fail(err.internal("Inventory item was not created"));
  } catch (error) {
    return isUniqueViolation(error)
      ? fail(err.conflict("Inventory item name already exists"))
      : fail(err.internal("Inventory item was not created"));
  }
};

export const adjustInventoryStock = async (input: { itemId: string; delta: number }): Promise<Result<InventoryItem>> =>
  sql.begin(async (tx) => {
    const [current] = await tx<DbInventoryItem[]>`
      SELECT id, name, quantity, labels, metadata, created_at
      FROM inventory.items
      WHERE id = ${input.itemId}::uuid
      FOR UPDATE
    `;
    if (!current) return fail(err.notFound("Inventory item"));

    const nextQuantity = current.quantity + input.delta;
    if (nextQuantity < 0) {
      return fail(err.conflict("Stock cannot become negative"));
    }

    const [updated] = await tx<DbInventoryItem[]>`
      UPDATE inventory.items
      SET quantity = ${nextQuantity}
      WHERE id = ${input.itemId}::uuid
      RETURNING id, name, quantity, labels, metadata, created_at
    `;

    await tx`
      INSERT INTO inventory.stock_movements (item_id, delta)
      VALUES (${input.itemId}::uuid, ${input.delta})
    `;

    return updated ? ok(mapInventoryItem(updated)) : fail(err.internal("Inventory item was not updated"));
  });

export const storeIntegrationCredential = async (input: { name: string; apiKey: string }): Promise<string> => {
  const encrypted = await secrets.encrypt({ apiKey: input.apiKey });
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO inventory.integration_credentials (name, value_encrypted)
    VALUES (${input.name}, ${encrypted})
    RETURNING id
  `;
  if (!row) throw new Error("Credential was not stored");
  return row.id;
};

export const readIntegrationCredential = async (id: string): Promise<{ apiKey: string } | null> => {
  const [row] = await sql<{ value_encrypted: string }[]>`
    SELECT value_encrypted
    FROM inventory.integration_credentials
    WHERE id = ${id}::uuid
  `;
  return row ? secrets.decrypt<{ apiKey: string }>(row.value_encrypted) : null;
};

// The application authorizes the operation before this bounded public request.
export async function readExternalInventoryStatus(signal: AbortSignal) {
  return requestPublicHttps({
    url: "https://api.example.com/status",
    method: "GET",
    headers: { accept: "application/json" },
    maxBytes: 64 * 1024,
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  });
}

type StockReport = { id: string; attempts: number; item_id: string; delta: number };

// Each replica starts it in lifecycle start and stops it in lifecycle stop.
export const stockReports = createPgOutbox<StockReport>({
  table: "inventory.stock_reports",
  name: "inventory:stock-reports",
  orderBy: "item_id",
  sequence: "seq",
  reconcileIntervalMs: 10_000,
  publish: async (report) => {
    const response = await requestPublicHttps({
      url: "https://erp.example.com/stock-movements",
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": report.id },
      body: new TextEncoder().encode(JSON.stringify({ itemId: report.item_id, delta: report.delta })),
      maxBytes: 16 * 1024,
      signal: AbortSignal.timeout(10_000),
    });
    // Retry what may succeed later; any other answer is final and removes the row.
    if (response.status === 429 || response.status >= 500) throw new Error(`ERP answered ${response.status}`);
  },
});

// The report commits with the stock change, so a crash after the commit cannot lose it. The UPDATE locks
// the item first: reports of one item get their seq in commit order, and an unknown item reports nothing.
export const reportStockChange = async (itemId: string, delta: number): Promise<boolean> => {
  const reported = await sql.begin(async (tx) => {
    const [item] = await tx`UPDATE inventory.items SET quantity = quantity + ${delta} WHERE id = ${itemId}::uuid RETURNING id`;
    if (!item) return false;
    await tx`INSERT INTO inventory.stock_reports (item_id, delta) VALUES (${itemId}::uuid, ${delta})`;
    return true;
  });
  if (reported) void stockReports.notify();
  return reported;
};
