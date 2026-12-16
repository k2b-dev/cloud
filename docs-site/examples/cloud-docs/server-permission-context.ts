import { sql } from "@k2b/cloud";
import {
  type AuthContext,
  type Authorized,
  auth,
  authorizedId,
  createPermissionContext,
  defineFactLoader,
  defineFamily,
  defineRule,
  getEffectivePermissions,
  grantRule,
  type PermissionLevel,
  type RequestAuthority,
  respond,
} from "@k2b/cloud/server";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";

const canonicalize = (id: string) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : null);

const document = grantRule({
  canonicalize,
  name: "inventory.document",
  binding: ({ actor }, id) =>
    actor.kind === "service_account" &&
    actor.serviceAccount.appId === "inventory" &&
    actor.serviceAccount.resourceType === "document" &&
    actor.serviceAccount.resourceId === id,
  accessIds: (id) => sql`SELECT access_id FROM inventory.document_access WHERE document_id = ${id}::uuid`,
});

function inventory(authority: RequestAuthority, db: typeof sql, signal?: AbortSignal) {
  const permissions = createPermissionContext(authority, { db, signal });
  return { db, permissions };
}

export async function rename(request: ReturnType<typeof inventory>, id: string, title: string) {
  const allowed = await request.permissions.require(document, id, "write");
  if (!allowed.ok) return allowed;
  await renameAuthorized(request.db, allowed.data, title);
  return ok();
}

async function renameAuthorized(db: typeof sql, target: Authorized<typeof document, "write">, title: string) {
  await db`UPDATE inventory.documents SET title = ${title} WHERE id = ${authorizedId(target, document, "write")}::uuid`;
}

export const router = new Hono<AuthContext>().use(auth.requireRole("authenticated")).post("/documents/:id/rename", async (c) => {
  const authority = auth.getAuthority(c);
  const result = await sql.begin((tx) => rename(inventory(authority, tx, c.req.raw.signal), c.req.param("id"), "Example"));
  return respond(c, result);
});

const privateFacts = defineFactLoader<string, { permission: PermissionLevel; locale: string }, { locale: string }>({
  name: "inventory.facts",
  canonicalize,
  load: async (scope, ids, db, entry, signal) => {
    signal?.throwIfAborted();
    if (scope.actor.kind === "service_account" && scope.actor.serviceAccount.kind === "resource_bound") return new Map();
    const levels = await getEffectivePermissions(
      {
        resources: ids.map((id) => ({
          subject: scope.accessSubject,
          accessIds: sql`SELECT access_id FROM inventory.document_access WHERE document_id = ${id}::uuid`,
        })),
      },
      db,
    );
    return new Map(ids.map((id, index) => [id, { permission: levels[index] ?? "none", locale: entry.locale }]));
  },
});
export const source = defineRule({ name: "inventory.source", loader: privateFacts, decide: (facts) => facts.permission });
export const areas = defineFamily({
  name: "inventory.areas",
  members: ["billing", "receipts"],
  load: async () => ({ billing: "none", receipts: "none" }),
});
