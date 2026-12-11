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

// Services consume the entry's snapshot and own domain reads and invariants.
export const readItem = async (input: { id: string; permissions: PermissionSet<string> }): Promise<Result<Item>> => {
  const [item] = await sql<Item[]>`SELECT id, name FROM inventory.items WHERE id=${input.id}::uuid`;
  return item ? ok(item) : fail(err.notFound("Item"));
};

const authorizeItem = async (id: string, subject: AccessSubject, ceiling: PermissionLevel) => {
  const resolved = await resolvePermissionSet(
    { accessSubject: subject, ceiling },
    { [id]: sql`SELECT access_id FROM inventory.item_access WHERE item_id=${id}::uuid` },
  );
  if (!resolved.ok) return resolved;
  const allowed = requirePermission(resolved.data, id, "read", err.notFound("Item"));
  return allowed.ok ? resolved : allowed;
};

// This route admits people, including delegated credentials. Validate the UUID before SQL.
export const itemRoutes = new Hono<AuthContext>()
  .use("*", auth.requireRole("authenticated"), auth.requireUser())
  .get("/:id", v("param", z.object({ id: z.uuid() })), async (c) => {
    const { id } = c.req.valid("param");
    const resolved = await authorizeItem(id, c.get("accessSubject"), "admin");
    if (!resolved.ok) return respond(c, resolved);
    return respond(c, readItem({ id, permissions: resolved.data }));
  });

// The job runner supplies freshly verified authority, scope ceiling and exact binding.
// Persist the workload/mandate reference, never a PermissionSet or a session.
export const runItemJob = async (run: {
  itemId: string;
  accessSubject: AccessSubject;
  ceiling: PermissionLevel;
}): Promise<Result<Item>> => {
  const resolved = await authorizeItem(run.itemId, run.accessSubject, run.ceiling);
  if (!resolved.ok) return resolved;
  return readItem({ id: run.itemId, permissions: resolved.data });
};
