import { expect, spyOn, test } from "bun:test";
import { err, type PermissionSet, requirePermission, resolvePermissionSet } from "../index";
import * as access from "./access";

test("the credential ceiling caps an entry-established minimum and keeps the snapshot immutable", async () => {
  const grants = spyOn(access, "getEffectivePermissions").mockResolvedValue(["admin"]);
  try {
    const permissions = await resolvePermissionSet({ accessSubject: null, ceiling: "read" }, { document: { atLeast: "admin" } });
    expect(requirePermission(permissions, "document", "read")).toEqual({ ok: true, data: "read" });
    expect(requirePermission(permissions, "document", "write").ok).toBe(false);
    expect(Object.isFrozen(permissions)).toBe(true);
    expect(grants).toHaveBeenCalledTimes(1);
    expect(grants.mock.calls[0]?.[0]).toEqual({ resources: [{ accessIds: [], subject: null, atLeast: "admin" }] });
  } finally {
    grants.mockRestore();
  }
});

test("empty grants need no database and preserve explicit denial semantics", async () => {
  const permissions = await resolvePermissionSet({ accessSubject: null }, { document: [] });
  expect(requirePermission(permissions, "document", "read")).toEqual({ ok: false, error: err.forbidden() });
  expect(requirePermission(permissions, "document", "read", err.notFound("Document"))).toEqual({
    ok: false,
    error: err.notFound("Document"),
  });
  expect(requirePermission(permissions, "document", "none")).toEqual({ ok: true, data: "none" });
  expect(Object.isFrozen(permissions)).toBe(true);
});

test("spreading public fields cannot elevate, rekey or replace the resolved contents", async () => {
  const permissions = await resolvePermissionSet({ accessSubject: null }, { document: [] });
  const elevated = { ...permissions, levels: { document: "admin" } };
  const replaced = { ...permissions, subject: { type: "user", userId: "replacement" } };
  const rekeyed = { ...permissions, levels: { other: "admin" } };
  expect(requirePermission(elevated, "document", "read").ok).toBe(false);
  expect(requirePermission(replaced, "document", "read").ok).toBe(false);
  // @ts-expect-error Adding a public field cannot resolve a different resource key.
  expect(requirePermission(rekeyed, "other", "read").ok).toBe(false);
  // @ts-expect-error A handmade object has no private resolved contents.
  expect(requirePermission({ levels: { document: "admin" } }, "document", "read").ok).toBe(false);
});

// These public-seam checks are compiled by the package typecheck, never executed.
const service = (_permissions: PermissionSet<"document">) => undefined;
const typeContract = async (id: string) => {
  // @ts-expect-error Only the resolver can produce the private resolved contents.
  service({ levels: { document: "admin" } });
  // @ts-expect-error A dynamic key erases which resources were resolved.
  await resolvePermissionSet({ accessSubject: null }, { [id]: [] });
  const permissions = await resolvePermissionSet({ accessSubject: null }, { document: [] });
  service(permissions);
  const owned = await resolvePermissionSet({ accessSubject: null }, { document: { atLeast: "write" } });
  service(owned);
  // @ts-expect-error The derived form also infers the exact key set.
  requirePermission(owned, "other", "read");
  // @ts-expect-error A derived minimum must be a Cloud permission level.
  await resolvePermissionSet({ accessSubject: null }, { document: { atLeast: "owner" } });
  // @ts-expect-error A widened key cannot bypass the resource contract through a minimum.
  await resolvePermissionSet({ accessSubject: null }, { [id]: { atLeast: "write" } });
  // @ts-expect-error Widening a set must not erase its resolved keys.
  const widened: PermissionSet<string> = permissions;
  void widened;
  // @ts-expect-error Public levels cannot replace the private contents.
  service({ ...permissions, levels: { document: "admin" } });
  // @ts-expect-error A spread cannot replace a subject or change the resolved decision.
  service({ ...permissions, subject: null });
  const empty = await resolvePermissionSet({ accessSubject: null }, {});
  // @ts-expect-error An empty set cannot satisfy a service's required key.
  service(empty);
  // @ts-expect-error An empty grant record resolves no resource keys.
  requirePermission(empty, "document", "read");
  const other = await resolvePermissionSet({ accessSubject: null }, { other: [] });
  // @ts-expect-error A different resource was never resolved.
  service(other);
  // @ts-expect-error Keys are inferred from the grants input.
  requirePermission(permissions, "other", "read");
  // @ts-expect-error No public levels expose mutable permission data.
  permissions.levels.document = "admin";
};
void typeContract;
