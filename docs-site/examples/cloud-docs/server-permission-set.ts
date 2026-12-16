import { sql } from "@k2b/cloud";
import {
  type AccessSubject,
  type AuthContext,
  auth,
  err,
  fail,
  ok,
  type PermissionLevel,
  type PermissionSet,
  type Result,
  requirePermission,
  resolvePermissionSet,
  respond,
  v,
} from "@k2b/cloud/server";
import { Hono } from "hono";
import { z } from "zod";

type Item = { id: string; name: string };

// Services require their operation's level from the snapshot without SQL.
export const readItem = async (input: { id: string; permissions: PermissionSet<"item"> }): Promise<Result<Item>> => {
  const allowed = requirePermission(input.permissions, "item", "read", err.notFound("Item"));
  if (!allowed.ok) return allowed;
  const [item] = await sql<Item[]>`SELECT id, name FROM inventory.items WHERE id=${input.id}::uuid`;
  return item ? ok(item) : fail(err.notFound("Item"));
};

// This route admits people, including delegated credentials. Validate the UUID before SQL.
export const itemRoutes = new Hono<AuthContext>()
  .use("*", auth.requireRole("authenticated"), auth.requireUser())
  .get("/:id", v("param", z.object({ id: z.uuid() })), async (c) => {
    const { id } = c.req.valid("param");
    const permissions = await resolvePermissionSet(
      { accessSubject: c.get("accessSubject") },
      { item: sql`SELECT access_id FROM inventory.item_access WHERE item_id=${id}::uuid` },
    );
    return respond(c, readItem({ id, permissions }));
  });

// The job runner supplies freshly verified authority, scope ceiling and exact binding.
// Persist the workload/mandate reference, never a PermissionSet or a session.
export const runItemJob = async (run: {
  itemId: string;
  accessSubject: AccessSubject;
  ceiling: PermissionLevel;
}): Promise<Result<Item>> => {
  const permissions = await resolvePermissionSet(
    { accessSubject: run.accessSubject, ceiling: run.ceiling },
    { item: sql`SELECT access_id FROM inventory.item_access WHERE item_id=${run.itemId}::uuid` },
  );
  return readItem({ id: run.itemId, permissions });
};

// An entry may derive a minimum from ownership metadata, before loading domain data.
export const ownedItemEntry = async (input: {
  itemId: string;
  accessSubject: AccessSubject | null;
  ceiling: PermissionLevel;
}): Promise<Result<Item>> => {
  const [identity] = await sql<{ owner_user_id: string }[]>`
    SELECT owner_user_id FROM inventory.items WHERE id = ${input.itemId}::uuid
  `;
  const permissions = await resolvePermissionSet(
    { accessSubject: input.accessSubject, ceiling: input.ceiling },
    {
      item: {
        grants: sql`SELECT access_id FROM inventory.item_access WHERE item_id = ${input.itemId}::uuid`,
        atLeast: input.accessSubject?.type === "user" && identity?.owner_user_id === input.accessSubject.userId ? "write" : "none",
      },
    },
  );
  return readItem({ id: input.itemId, permissions });
};
