import { expect, test } from "bun:test";
import { SQL } from "bun";
import { err, type PermissionSet, requirePermission, resolvePermissionSet } from "../index";

test("empty grants need no database and preserve explicit denial semantics", async () => {
  const db = new SQL("postgres://test:test@127.0.0.1:1/unused_test");
  try {
    const resolved = await resolvePermissionSet({ accessSubject: null, db }, { missing: [] });
    if (!resolved.ok) throw new Error(resolved.error.message);
    expect(resolved.data.levels).toEqual({ missing: "none" });
    expect(requirePermission(resolved.data, "missing", "read")).toEqual({ ok: false, error: err.forbidden() });
    expect(requirePermission(resolved.data, "missing", "read", err.notFound("Document"))).toEqual({
      ok: false,
      error: err.notFound("Document"),
    });
    expect(requirePermission(resolved.data, "missing", "none")).toEqual({ ok: true, data: undefined });
    expect(Object.isFrozen(resolved.data)).toBe(true);
    expect(Object.isFrozen(resolved.data.levels)).toBe(true);
  } finally {
    await db.close();
  }
});

// These public-seam checks are compiled by the package typecheck, never executed.
const service = (_permissions: PermissionSet<"document">) => undefined;
const typeContract = async () => {
  // @ts-expect-error Only the resolver can produce the private PermissionSet brand.
  service({ subject: null, levels: { document: "admin" } });
  const resolved = await resolvePermissionSet({ accessSubject: null }, { document: [] });
  const empty = await resolvePermissionSet({ accessSubject: null }, {});
  if (empty.ok) {
    // @ts-expect-error An empty grant record resolves no resource keys.
    requirePermission(empty.data, "document", "read");
  }
  if (resolved.ok) {
    service(resolved.data);
    const other = await resolvePermissionSet({ accessSubject: null }, { other: [] });
    if (other.ok) {
      // @ts-expect-error A different resource was never resolved.
      service(other.data);
    }
    // @ts-expect-error Keys are restricted to the resources that were resolved.
    requirePermission(resolved.data, "other", "read");
    // @ts-expect-error Snapshot levels are immutable.
    resolved.data.levels.document = "admin";
  }
};
void typeContract;
