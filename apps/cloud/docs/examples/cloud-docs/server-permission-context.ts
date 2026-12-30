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
import { isCodeAccount } from "@k2b/cloud/services";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";

const canonicalize = (id: string) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : null);

/** The object that a service account stays at. Null for a person and for every other account, also that of a Code. */
const objectOfAccount = ({ actor }: RequestAuthority) => {
  if (!("serviceAccount" in actor) || isCodeAccount(actor.serviceAccount)) return null;
  const { owner } = actor.serviceAccount;
  return owner?.kind === "resource" ? owner.ref : null;
};

const document = grantRule({
  canonicalize,
  name: "inventory.document",
  binding: (authority, id) => {
    const object = objectOfAccount(authority);
    return object?.type === "inventory.document" && object.id === id;
  },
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
    if (objectOfAccount(scope)) return new Map();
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
