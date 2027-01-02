import { afterEach, expect, spyOn, test } from "bun:test";
import * as provider from "@k2b/cloud/capabilities/server";
import { factsOfSort } from "../../../../../../scripts/fixtures/service-account-facts";
import {
  type CodeContext,
  CodeOwnerUnavailableError,
  codePageOwnerPersonName,
  isCodePageMember,
  readAnsweringCodeOwner,
  readCodeOwner,
} from "./access";
import { readModelNames } from "./read-model/names";

const owner = { kind: "resource" as const, ref: { type: "mail.mailbox", id: "m1" } };
const authority = (credentialKind: string) =>
  ({
    actor: { kind: "user", user: { id: "u1", uid: "u1", roles: [] } },
    accessSubject: { type: "user", userId: "u1" },
    credentialKind,
    scopes: [],
  }) as never;
const manifest = {
  appId: "mail",
  types: [{ localId: "mailbox", reader: "mailbox.read" }],
  queries: [{ localId: "mailbox.read" }],
  actions: [],
};
const answer = { ok: true, data: { data: { view: { title: "info@", permission: "admin" } } } };
const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test("under a capability invocation the owner is asked through the nested query, which is the only allowed way", async () => {
  spies.push(spyOn(provider, "getCapabilityCatalogApp").mockResolvedValue({ ok: true, data: { manifest } } as never));
  const direct = spyOn(provider, "invokeCapabilityWithDataSchema");
  spies.push(direct);
  const asked: unknown[] = [];
  const query = (async (invocation: unknown) => {
    asked.push(invocation);
    return answer;
  }) as never;
  const context: CodeContext = { authority: authority("invocation"), query, ownerReaderAnswer: null };
  expect(await readCodeOwner(owner, context)).toEqual({ title: "info@", admin: true });
  expect(await readCodeOwner(owner, context)).toEqual({ title: "info@", admin: true });
  const names = await readModelNames([], context, [], [owner.ref, { ...owner.ref, id: "other-mailbox" }]);
  expect(names.target(owner.ref)).toEqual({ name: "info@", readable: true });
  expect(names.target({ ...owner.ref, id: "other-mailbox" })).toMatchObject({ readable: false, unavailable: true });
  expect(JSON.stringify(names.target({ ...owner.ref, id: "other-mailbox" }))).not.toContain("info@");
  expect(asked).toEqual([{ appId: "mail", capabilityId: "mailbox.read", input: { id: "m1" }, signal: undefined }]);
  expect(direct).not.toHaveBeenCalled();
});

test("a read that keeps the owner reader answer asks the owner once for all its permission checks (#31)", async () => {
  spies.push(spyOn(provider, "getCapabilityCatalogApp").mockResolvedValue({ ok: true, data: { manifest } } as never));
  let asked = 0;
  // A second nested query under the same invocation is refused, as the platform allows only one.
  const query = (async () =>
    ++asked === 1 ? answer : { ok: false, error: { code: "FORBIDDEN", message: "one dependency only" } }) as never;
  const context = { authority: authority("invocation"), query, ownerReaderAnswer: null };
  for (let check = 0; check < 3; check++) expect(await readCodeOwner(owner, context)).toEqual({ title: "info@", admin: true });
  expect(asked).toBe(1);
  // Without the kept answer (actions, durable work), every read asks again.
  asked = 0;
  const durable = { authority: authority("invocation"), query };
  expect(await readCodeOwner(owner, durable)).toEqual({ title: "info@", admin: true });
  expect(await readCodeOwner(owner, durable)).toBeNull();
});

test("a session keeps asking directly under its own authority", async () => {
  spies.push(spyOn(provider, "getCapabilityCatalogApp").mockResolvedValue({ ok: true, data: { manifest } } as never));
  const direct = spyOn(provider, "invokeCapabilityWithDataSchema").mockResolvedValue(answer as never);
  spies.push(direct);
  expect(await readCodeOwner(owner, { authority: authority("session") })).toEqual({ title: "info@", admin: true });
  expect(direct).toHaveBeenCalledTimes(1);
});

test("Code on a type its app no longer declares (a table of the old Grids) has no owner and an unavailable name, without asking the app", async () => {
  const grids = {
    appId: "grids",
    types: [{ localId: "base", reader: "base.read" }],
    queries: [{ localId: "base.read" }],
    actions: [],
  };
  spies.push(spyOn(provider, "getCapabilityCatalogApp").mockResolvedValue({ ok: true, data: { manifest: grids } } as never));
  const direct = spyOn(provider, "invokeCapabilityWithDataSchema");
  spies.push(direct);
  const old = { type: "grids.table", id: "AbC123" };
  const context: CodeContext = { authority: authority("session") };
  expect(await readCodeOwner({ kind: "resource", ref: old }, context)).toBeNull();
  const names = await readModelNames([], context, [], [old]);
  expect(names.target(old)).toMatchObject({ readable: false, unavailable: true });
  expect(direct).not.toHaveBeenCalled();
});

test("an application that is not registered is no answer for an activation, and no owner for everybody else", async () => {
  const catalog = spyOn(provider, "getCapabilityCatalogApp").mockResolvedValue({ ok: true, data: null, absent: true });
  spies.push(catalog);
  const context: CodeContext = { authority: authority("session") };
  expect(await readCodeOwner(owner, context)).toBeNull();
  await expect(readAnsweringCodeOwner(owner, context)).rejects.toBeInstanceOf(CodeOwnerUnavailableError);
  // The application is there, and this person may not use it.
  catalog.mockResolvedValue({ ok: true, data: null });
  expect(await readAnsweringCodeOwner(owner, context)).toBeNull();
});

const viewer = (profile: "user" | "guest", credentialKind = "session") =>
  ({
    actor: { kind: "user", user: { id: "u1", uid: "lea", displayName: "Lea Muster", roles: [], profile } },
    accessSubject: { type: "user", userId: "u1" },
    credentialKind,
  }) as never;

test("F26: members read the name of the person who owns a Code page; visitors, guests and workloads never do", () => {
  expect(isCodePageMember(viewer("user"))).toBe(true);
  expect(codePageOwnerPersonName(viewer("user"), "Jana Probe")).toBe("Jana Probe");
  for (const other of [viewer("guest"), viewer("user", "api_key"), viewer("user", "oauth"), {}])
    expect(codePageOwnerPersonName(other, "Jana Probe")).toBeNull();
  // A workload acting for nobody, or a session whose subject is someone else, is no member.
  expect(
    isCodePageMember({
      actor: { kind: "service_account", serviceAccount: { id: "sa", ...factsOfSort("code"), status: "active" } },
      accessSubject: { type: "service_account", serviceAccountId: "sa" },
      credentialKind: "session",
    } as never),
  ).toBe(false);
  expect(isCodePageMember({ ...(viewer("user") as object), accessSubject: { type: "user", userId: "someone-else" } } as never)).toBe(false);
  expect(codePageOwnerPersonName(viewer("user"), null)).toBeNull();
});

test("F26 leaves readCodeOwner alone: it names a person only to that person, also to readers of the Code", async () => {
  const self = { authority: { ...(viewer("user") as object), scopes: [] } as never };
  expect(await readCodeOwner({ kind: "person", userId: "u1" }, self)).toEqual({ title: "Lea Muster", admin: true });
  expect(await readCodeOwner({ kind: "person", userId: "someone-else" }, self)).toBeNull();
});
