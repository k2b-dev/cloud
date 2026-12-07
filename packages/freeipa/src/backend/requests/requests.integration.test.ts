import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { AccountSourceError, SourceAccount, SourceSyncResult } from "@k2b/cloud/contracts";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "../../migrate";
import type { NewEntry, Target } from "./directory";
import {
  approve,
  confirmEmail,
  deny,
  listRequests,
  REQUEST_PAGE,
  type RequestDeps,
  requestForAccount,
  requestOf,
  requestWithoutAccount,
  withdraw,
} from "./index";

const refused = (code: AccountSourceError["code"], extra: Partial<AccountSourceError> = {}) => ({
  ok: false as const,
  error: { code, message: code, status: 409 as const, ...extra },
});
const result = (accounts: Partial<SourceSyncResult["accounts"]>, conflicts: SourceSyncResult["conflicts"] = []): SourceSyncResult => ({
  accounts: { created: 0, updated: 0, removed: 0, skipped: 0, ...accounts },
  groups: { created: 0, updated: 0, deleted: 0 },
  memberships: 0,
  conflicts,
  protectedAdmins: [],
});
const admin = "00000000-0000-4000-8000-0000000000aa";
const person = { id: "00000000-0000-4000-8000-0000000000b1", handle: "ada", email: "Ada@Example.test", signIn: { userId: "u", sid: "s" } };
const ticket = "00000000-0000-4000-8000-0000000000c1";
const input = { givenName: "Ada", familyName: "Lovelace", comment: "Lab access" };
const expiresAt = "2031-01-01T00:00:00.000Z";

type Entry = { externalId: string; marker: string; email: string; password: string; locked: boolean; grouped: boolean };
type Step = "create" | "reopen" | "provision" | "lock" | "upsert" | "changeSource" | "welcome";

/**
 * Core, FreeIPA and the mail as the flows see them, recording every call. FreeIPA keeps its entries; Core keeps the
 * accounts it took, the person's Core account until it moves, and its proof until it is used.
 */
const fakes = () => {
  const calls: { method: string; input: unknown }[] = [];
  const mails: { kind: string; to: string; detail?: unknown }[] = [];
  const record =
    <T>(method: string, answer: (...args: never[]) => T) =>
    async (...args: unknown[]): Promise<Awaited<T>> => {
      // Calls with two arguments, such as a ticket for a request, are recorded with both.
      calls.push({ method, input: args.length > 1 ? args : args[0] });
      return await answer(...(args as never[]));
    };
  const state = {
    accepting: true,
    taken: new Set<string>(),
    handles: new Set<string>(),
    /** FreeIPA's users by name. */
    entries: new Map<string, Entry>(),
    /** External IDs of the accounts Core holds for the source. */
    core: new Set<string>(),
    /** Usernames of Core accounts of other sources, such as the person's own until it moves. */
    local: new Set<string>([person.handle]),
    ticketUsed: false,
    /** Steps that fail: FreeIPA or Core is unavailable, or Core refuses with a conflict. */
    down: new Set<Step>(),
    /** A step that stops the approval right after its effect, as when the process ends. */
    crash: null as Step | null,
    /** Runs inside a step, to change the request while the approval waits. */
    during: null as null | { step: Step; run: () => Promise<void> },
  };
  const effect = async (step: Step) => {
    if (state.during?.step === step) await state.during.run();
    if (state.crash === step) throw new Error(`stopped after ${step}`);
  };
  const mine = (target: Target) => {
    const entry = state.entries.get(target.handle);
    return entry && entry.marker === target.marker && (target.externalId === null || entry.externalId === target.externalId)
      ? entry
      : undefined;
  };
  const accountOf = (handle: string, entry: Entry): SourceAccount => ({
    externalId: entry.externalId,
    handle,
    profile: "user",
    givenName: "Ada",
    familyName: "Lovelace",
    displayName: "Ada Lovelace",
    email: entry.email,
    expiresAt,
    locked: entry.locked,
    admin: false,
  });
  const upsert = async ({ account }: { account: SourceAccount }) => {
    if (state.down.has("upsert"))
      return { ok: true as const, data: result({}, [{ kind: "account", externalId: "x", code: "email_taken" }]) };
    if (state.core.has(account.externalId)) return { ok: true as const, data: result({ updated: 1 }) };
    if (state.local.has(account.handle))
      return { ok: true as const, data: result({}, [{ kind: "account", externalId: account.externalId, code: "handle_taken" }]) };
    state.core.add(account.externalId);
    await effect("upsert");
    return { ok: true as const, data: result({ created: 1 }) };
  };
  const changeSource = async ({ account }: { account: SourceAccount }) => {
    if (state.down.has("changeSource")) return refused("account_source_unavailable");
    if (state.ticketUsed) return refused("ticket_invalid");
    state.ticketUsed = true;
    state.local.delete(account.handle);
    state.core.add(account.externalId);
    await effect("changeSource");
    return { ok: true as const, data: { accountId: person.id } };
  };
  const deps: RequestDeps = {
    accepting: async () => state.accepting,
    expiry: async () => new Date(expiresAt),
    source: {
      status: record("status", () => ({
        ok: true as const,
        data: { owned: true, generation: 1, next: { generation: 2, observedAt: "2030-01-02T03:04:05.000001Z" } },
      })),
      emailTaken: record("emailTaken", (input: { email: string }) => ({
        ok: true as const,
        data: { taken: state.taken.has(input.email) },
      })),
      reserveHandle: record("reserveHandle", (input: { handle: string }) =>
        state.handles.has(input.handle)
          ? refused("handle_taken", { suggestion: `${input.handle}2` })
          : { ok: true as const, data: { handle: input.handle } },
      ),
      upsert: record("upsert", upsert),
      changeSource: record("changeSource", changeSource),
      ticketForRequest: record("ticketForRequest", () => ({ ok: true as const, data: { ticket } })),
      dropTicket: record("dropTicket", () => ({ ok: true as const, data: { dropped: true as const } })),
    } as unknown as RequestDeps["source"],
    directory: {
      create: record("create", async (entry: NewEntry) => {
        if (state.down.has("create")) return { kind: "unavailable" as const };
        const found = state.entries.get(entry.handle);
        if (found)
          return found.marker === entry.marker ? { kind: "created" as const, externalId: found.externalId } : { kind: "exists" as const };
        const created = { externalId: `e-${entry.handle}`, marker: entry.marker, email: entry.email, password: entry.password };
        state.entries.set(entry.handle, { ...created, locked: false, grouped: false });
        await effect("create");
        return { kind: "created" as const, externalId: created.externalId };
      }),
      reopen: record("reopen", async (target: Target, password: string) => {
        if (state.down.has("reopen")) return "unavailable" as const;
        const entry = mine(target);
        if (!entry) return "other" as const;
        Object.assign(entry, { password, locked: false });
        return "reopened" as const;
      }),
      provision: record("provision", async (target: Target) => {
        if (state.down.has("provision")) return { kind: "unavailable" as const };
        const entry = mine(target);
        if (!entry) return { kind: "other" as const };
        entry.grouped = true;
        await effect("provision");
        return { kind: "account" as const, account: accountOf(target.handle, entry) };
      }),
      lock: record("lock", async (target: Target) => {
        if (state.down.has("lock")) return false;
        const entry = mine(target);
        if (entry) entry.locked = true;
        return true;
      }),
    },
    mail: {
      confirm: async (to, token) => void mails.push({ kind: "confirm", to, detail: token }),
      signIn: async (to) => void mails.push({ kind: "signIn", to }),
      denied: async (_request, to, reason) => void mails.push({ kind: "denied", to, detail: reason }),
      welcome: async (key, to, entry) => {
        mails.push({ kind: "welcome", to, detail: { key, ...entry } });
        await effect("welcome");
      },
    },
  };
  return { deps, calls, mails, state, methods: () => calls.map((call) => call.method) };
};

type Stored = {
  id: string;
  status: string;
  external_id: string | null;
  handle: string | null;
  failure: string | null;
  creating_at: Date | null;
  ticket: string | null;
};
const row = async (email: string) => {
  const [found] = await sql<Stored[]>`SELECT id, status, external_id, handle, failure, creating_at, ticket::text AS ticket
    FROM freeipa.account_requests WHERE email = ${email} ORDER BY created_at DESC LIMIT 1`;
  return found;
};

/** A confirmed request of a person without an account. */
const confirmed = async (run: ReturnType<typeof fakes>, email = "eve@example.test") => {
  await requestWithoutAccount(run.deps, { ...input, email }, "en");
  await confirmEmail(run.deps, run.mails.at(-1)!.detail as string);
  run.calls.length = 0;
  run.mails.length = 0;
  return (await row(email))!.id;
};

/** A signed-in person's request, with Core's proof. */
const signedIn = async (run: ReturnType<typeof fakes>) => {
  await requestForAccount(run.deps, person, input);
  run.calls.length = 0;
  return (await row("ada@example.test"))!.id;
};

suiteFor("database")("account requests", () => {
  beforeAll(async () => {
    await migrate();
  });
  beforeEach(async () => {
    await sql`DELETE FROM freeipa.account_requests`;
  });

  test("a person without an account confirms the email first; nothing tells whether the email has an account", async () => {
    const run = fakes();
    run.state.accepting = false;
    expect(await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en")).toEqual({
      ok: false,
      error: { code: "disabled" },
    });

    run.state.accepting = true;
    run.state.taken = new Set(["bob@example.test"]);
    // An email with an account gets a mail asking to sign in there; no request is stored.
    expect(await requestWithoutAccount(run.deps, { ...input, email: "Bob@Example.test" }, "en")).toEqual({
      ok: true,
      data: { accepted: true },
    });
    expect(run.mails).toEqual([{ kind: "signIn", to: "bob@example.test" }]);
    expect(await row("bob@example.test")).toBeUndefined();

    // Any other email gets a link; a second request replaces the link, so only the newest works.
    await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en");
    await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en");
    const [first, second] = run.mails.slice(1).map((mail) => mail.detail as string);
    expect(await row("eve@example.test")).toMatchObject({ status: "unconfirmed" });
    expect(await listRequests()).toEqual({ requests: [], next: null });
    expect(await confirmEmail(run.deps, first!)).toEqual({ ok: true, data: { confirmed: false } });
    // While requests are closed, a link confirms nothing.
    run.state.accepting = false;
    expect(await confirmEmail(run.deps, second!)).toEqual({ ok: false, error: { code: "disabled" } });
    run.state.accepting = true;
    expect(await confirmEmail(run.deps, second!)).toEqual({ ok: true, data: { confirmed: true } });
    expect(await confirmEmail(run.deps, second!)).toEqual({ ok: true, data: { confirmed: false } });
    expect((await listRequests()).requests).toEqual([
      expect.objectContaining({ email: "eve@example.test", account: null, status: "pending", comment: "Lab access" }),
    ]);

    // While a confirmed request waits, a new one for the email sends nothing.
    run.mails.length = 0;
    await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en");
    expect(run.mails).toEqual([]);
  });

  test("a confirmation link ends after 24 hours, and old unconfirmed requests are cleared", async () => {
    const run = fakes();
    await requestWithoutAccount(run.deps, { ...input, email: "old@example.test" }, "en");
    await sql`UPDATE freeipa.account_requests SET created_at = now() - interval '25 hours'`;
    expect(await confirmEmail(run.deps, run.mails[0]!.detail as string)).toEqual({ ok: true, data: { confirmed: false } });
    await requestWithoutAccount(run.deps, { ...input, email: "new@example.test" }, "en");
    expect(await row("old@example.test")).toBeUndefined();
  });

  test("a signed-in person's request carries Core's proof; it needs a recent sign-in and ends with a withdrawal", async () => {
    const run = fakes();
    expect(await requestForAccount(run.deps, { ...person, signIn: null }, input)).toEqual({ ok: false, error: { code: "reauthenticate" } });

    run.deps.source.ticketForRequest = async () => refused("reauthenticate");
    expect(await requestForAccount(run.deps, person, input)).toEqual({ ok: false, error: { code: "reauthenticate" } });
    expect(await row("ada@example.test")).toBeUndefined();

    // Until Core issued the proof, nobody sees the request; one that stopped there gives way to the next.
    const issued = fakes();
    const seen: unknown[] = [];
    issued.deps.source.ticketForRequest = async () => {
      seen.push(await row("ada@example.test"), await listRequests(), await requestOf(person.id));
      return { ok: true as const, data: { ticket } };
    };
    await sql`INSERT INTO freeipa.account_requests (account, handle, email, given_name, family_name, status)
      VALUES (${person.id}::uuid, 'ada', 'ada@example.test', 'Ada', 'Lovelace', 'unconfirmed')`;
    const created = await requestForAccount(issued.deps, person, input);
    if (!created.ok) throw new Error(created.error.code);
    expect(seen).toEqual([
      expect.objectContaining({ id: created.data.request, status: "unconfirmed" }),
      { requests: [], next: null },
      null,
    ]);
    expect(await row("ada@example.test")).toMatchObject({ status: "pending", ticket });
    expect(await requestForAccount(issued.deps, person, input)).toEqual({ ok: false, error: { code: "already_requested" } });
    expect(await requestOf(person.id)).toMatchObject({ handle: "ada", email: "ada@example.test", status: "pending" });

    expect(await withdraw(issued.deps, person.id)).toEqual({ withdrawn: true });
    expect(issued.calls.at(-1)).toEqual({ method: "dropTicket", input: { ticket } });
    expect(await requestOf(person.id)).toBeNull();
    expect(await withdraw(issued.deps, person.id)).toEqual({ withdrawn: false });
  });

  test("an approval reserves the username, creates and provisions the entry, mails, and only then completes", async () => {
    const run = fakes();
    const id = await confirmed(run);

    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "handle_required" } });
    run.state.handles = new Set(["eve"]);
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({
      ok: false,
      error: { code: "handle_taken", suggestion: "eve2" },
    });
    // Meanwhile an account got the email: the administrator declines and the person signs in instead.
    run.state.taken = new Set(["eve@example.test"]);
    expect(await approve(run.deps, id, { handle: "eve2" }, admin, "en")).toEqual({ ok: false, error: { code: "email_taken" } });
    run.state.taken = new Set();
    // Another entry has the name: it stays untouched, and the administrator picks another name.
    run.state.entries.set("eve2", { externalId: "foreign", marker: "", email: "x", password: "x", locked: false, grouped: false });
    expect(await approve(run.deps, id, { handle: "eve2" }, admin, "en")).toEqual({ ok: false, error: { code: "entry_exists" } });
    expect(run.methods()).not.toContain("lock");
    expect(await row("eve@example.test")).toMatchObject({ status: "pending", external_id: null, handle: null, creating_at: null });

    run.calls.length = 0;
    const during: (Stored | undefined)[] = [];
    run.state.during = { step: "welcome", run: async () => void during.push(await row("eve@example.test")) };
    expect(await approve(run.deps, id, { handle: "eve3" }, admin, "en")).toEqual({ ok: true, data: { handle: "eve3" } });
    expect(run.methods()).toEqual(["status", "emailTaken", "reserveHandle", "create", "provision", "upsert"]);
    const entry = run.calls[3]!.input as NewEntry;
    expect(entry).toMatchObject({
      handle: "eve3",
      marker: `Cloud account request ${id}`,
      displayName: "Ada Lovelace",
      email: "eve@example.test",
    });
    // Core takes the account as FreeIPA shows it after provisioning.
    expect(run.calls[5]!.input).toEqual({
      observedAt: "2030-01-02T03:04:05.000001Z",
      account: expect.objectContaining({ externalId: "e-eve3", handle: "eve3", profile: "user", expiresAt, locked: false }),
    });
    expect(run.state.entries.get("eve3")).toMatchObject({ grouped: true, locked: false, password: entry.password });
    expect(run.mails).toEqual([
      {
        kind: "welcome",
        to: "eve@example.test",
        detail: {
          key: expect.stringMatching(new RegExp(`^${id}:`)),
          handle: "eve3",
          password: entry.password,
          expiresAt: new Date(expiresAt),
        },
      },
    ]);
    expect(during).toEqual([expect.objectContaining({ status: "approving" })]);
    expect(await row("eve@example.test")).toMatchObject({ status: "completed", external_id: "e-eve3", handle: "eve3" });
    expect(await approve(run.deps, id, { handle: "eve3" }, admin, "en")).toEqual({ ok: false, error: { code: "not_pending" } });
  });

  test("when Core refuses after the entry exists, the entry is locked and a second approval reuses it", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.down.add("upsert");
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({
      ok: false,
      error: { code: "refused", source: "email_taken" },
    });
    expect(run.methods().slice(-2)).toEqual(["upsert", "lock"]);
    expect(run.state.entries.get("eve")?.locked).toBe(true);
    expect(await row("eve@example.test")).toMatchObject({ status: "open", external_id: "e-eve", failure: "refused" });

    run.state.down.delete("upsert");
    run.calls.length = 0;
    // The entry keeps its username: the administrator's new one does not apply. The email and username were checked.
    expect(await approve(run.deps, id, { handle: "other" }, admin, "en")).toEqual({ ok: true, data: { handle: "eve" } });
    expect(run.methods()).toEqual(["status", "reopen", "provision", "upsert"]);
    expect(run.state.entries.get("eve")?.locked).toBe(false);
  });

  test("every failure after FreeIPA was asked locks the entry; a lock that fails is shown", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.down.add("provision");
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({ ok: false, error: { code: "directory_unavailable" } });
    expect(run.state.entries.get("eve")?.locked).toBe(true);
    expect(await row("eve@example.test")).toMatchObject({ status: "open", failure: "directory_unavailable" });

    run.state.down = new Set(["reopen", "lock"]);
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "directory_unavailable" } });
    expect(await row("eve@example.test")).toMatchObject({ status: "open", failure: "entry_unlocked" });
  });

  test("an approval that stopped after FreeIPA created the entry finds it again by its marker", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.crash = "create";
    await expect(approve(run.deps, id, { handle: "eve" }, admin, "en")).rejects.toThrow("stopped after create");
    // The ID never reached the request, but the username did: the entry is found and locked by the marker.
    expect(await row("eve@example.test")).toMatchObject({ status: "pending", external_id: null, handle: "eve", failure: "unavailable" });
    expect(run.state.entries.get("eve")?.locked).toBe(true);

    run.state.crash = null;
    run.calls.length = 0;
    expect(await approve(run.deps, id, { handle: "someone" }, admin, "en")).toEqual({ ok: true, data: { handle: "eve" } });
    expect(run.methods()).toEqual(["status", "emailTaken", "reserveHandle", "create", "provision", "upsert"]);
    expect([...run.state.entries.keys()]).toEqual(["eve"]);
  });

  test("an approval that stopped after Core took the account completes on the next one with a new password", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.crash = "welcome";
    await expect(approve(run.deps, id, { handle: "eve" }, admin, "en")).rejects.toThrow("stopped after welcome");
    expect(await row("eve@example.test")).toMatchObject({ status: "open", external_id: "e-eve" });
    expect(run.state.entries.get("eve")?.locked).toBe(true);

    // Core's account now has the email and the username: neither is checked again, and Core updates its account.
    run.state.crash = null;
    run.state.taken = new Set(["eve@example.test"]);
    run.state.handles = new Set(["eve"]);
    run.calls.length = 0;
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: true, data: { handle: "eve" } });
    expect(run.methods()).toEqual(["status", "reopen", "provision", "upsert"]);
    const [first, second] = run.mails.map((mail) => mail.detail as { key: string; password: string });
    expect(second!.key).not.toBe(first!.key);
    expect(second!.password).not.toBe(first!.password);
    expect(run.state.core).toEqual(new Set(["e-eve"]));
  });

  test("a signed-in person's account moves with the proof and keeps its username, also across a stop", async () => {
    const run = fakes();
    const id = await signedIn(run);
    expect(await approve(run.deps, id, { handle: "someone" }, admin, "en")).toEqual({ ok: true, data: { handle: "ada" } });
    expect(run.methods()).toEqual(["status", "reserveHandle", "create", "provision", "changeSource"]);
    expect(run.calls[1]!.input).toEqual({ kind: "account", handle: "ada", account: person.id });
    expect(run.calls[4]!.input).toMatchObject({ direction: "takeover", ticket, account: expect.objectContaining({ handle: "ada" }) });

    // Core moved the account and used the proof, then the approval stopped: the next one finds the account in Core.
    await sql`DELETE FROM freeipa.account_requests`;
    const stopped = fakes();
    const again = await signedIn(stopped);
    stopped.state.crash = "changeSource";
    await expect(approve(stopped.deps, again, {}, admin, "en")).rejects.toThrow("stopped after changeSource");
    stopped.state.crash = null;
    stopped.calls.length = 0;
    expect(await approve(stopped.deps, again, {}, admin, "en")).toEqual({ ok: true, data: { handle: "ada" } });
    expect(stopped.methods()).toEqual(["status", "reopen", "provision", "changeSource", "upsert"]);
    expect(stopped.state.core).toEqual(new Set(["e-ada"]));
  });

  test("a used proof without an earlier move is refused, never a second account", async () => {
    const run = fakes();
    const id = await signedIn(run);
    run.state.down.add("changeSource");
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "unavailable" } });
    // Core was asked but did not move the account; the proof then ends elsewhere, for example with the sign-in epoch.
    run.state.down.delete("changeSource");
    run.state.ticketUsed = true;
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "refused", source: "ticket_invalid" } });
    expect(run.state.core).toEqual(new Set());
    expect(run.state.entries.get("ada")?.locked).toBe(true);
  });

  test("an approval under way is not taken twice; one taken over after five minutes changes nothing more", async () => {
    const run = fakes();
    const id = await signedIn(run);
    await sql`UPDATE freeipa.account_requests SET status = 'approving', claimed_at = now(), attempt = gen_random_uuid() WHERE id = ${id}::uuid`;
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "not_pending" } });
    expect(await deny(run.deps, id, undefined, admin, "en")).toEqual({ ok: false, error: { code: "not_pending" } });
    await sql`UPDATE freeipa.account_requests SET claimed_at = now() - interval '6 minutes' WHERE id = ${id}::uuid`;

    // While this attempt waits for FreeIPA, another takes the request over.
    run.state.during = {
      step: "create",
      run: async () => void (await sql`UPDATE freeipa.account_requests SET attempt = gen_random_uuid() WHERE id = ${id}::uuid`),
    };
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "not_pending" } });
    expect(run.methods()).not.toContain("changeSource");
    expect(await row("ada@example.test")).toMatchObject({ status: "approving", external_id: null });
  });

  test("approvals wait while requests are closed", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.accepting = false;
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({ ok: false, error: { code: "disabled" } });
    expect(run.calls).toEqual([]);
    expect(await row("eve@example.test")).toMatchObject({ status: "pending" });
  });

  test("a declined request ends Core's proof, and the person gets the reason", async () => {
    const run = fakes();
    const id = await signedIn(run);
    expect(await deny(run.deps, id, " Not a member of the lab. ", admin, "en")).toEqual({ ok: true, data: { denied: true } });
    expect(run.calls.at(-1)).toEqual({ method: "dropTicket", input: { ticket } });
    expect(run.mails).toEqual([{ kind: "denied", to: "ada@example.test", detail: "Not a member of the lab." }]);
    expect(await deny(run.deps, crypto.randomUUID(), undefined, admin, "en")).toEqual({ ok: false, error: { code: "not_found" } });
  });

  test("waiting requests page oldest first", async () => {
    await sql`INSERT INTO freeipa.account_requests (email, given_name, family_name, status, created_at)
      SELECT 'p' || n || '@example.test', 'P', 'Example', 'pending', now() - make_interval(secs => 1000 - n)
      FROM generate_series(1, ${REQUEST_PAGE + 1}) n`;
    const first = await listRequests();
    expect(first.requests).toHaveLength(REQUEST_PAGE);
    expect(first.requests[0]?.email).toBe("p1@example.test");
    const second = await listRequests(first.next ?? undefined);
    expect(second).toEqual({ requests: [expect.objectContaining({ email: `p${REQUEST_PAGE + 1}@example.test` })], next: null });
  });
});
