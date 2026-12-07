import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { AccountSourceError, SourceSyncResult } from "@k2b/cloud/contracts";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "../../migrate";
import type { NewEntry } from "./directory";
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
const stored: SourceSyncResult = {
  accounts: { created: 1, updated: 0, removed: 0, skipped: 0 },
  groups: { created: 0, updated: 0, deleted: 0 },
  memberships: 0,
  conflicts: [],
  protectedAdmins: [],
};
const admin = "00000000-0000-4000-8000-0000000000aa";
const person = { id: "00000000-0000-4000-8000-0000000000b1", handle: "ada", email: "Ada@Example.test", signIn: { userId: "u", sid: "s" } };
const input = { givenName: "Ada", familyName: "Lovelace", comment: "Lab access" };

/** Core, FreeIPA and the mail as the flows see them, recording every call. */
const fakes = () => {
  const calls: { method: string; input: unknown }[] = [];
  const mails: { kind: string; to: string; detail?: unknown }[] = [];
  const record =
    <T>(method: string, answer: (input: unknown) => T) =>
    async (...args: unknown[]) => {
      // Calls with two arguments, such as a ticket for a request, are recorded with both.
      calls.push({ method, input: args.length > 1 ? args : args[0] });
      return answer(args.at(-1));
    };
  let accepting = true;
  let taken = new Set<string>();
  let handles = new Set<string>();
  let entries = new Set<string>();
  let core: "accept" | "conflict" = "accept";
  const deps: RequestDeps = {
    accepting: async () => accepting,
    expiry: async () => new Date("2031-01-01T00:00:00Z"),
    source: {
      status: record("status", () => ({
        ok: true as const,
        data: { owned: true, generation: 1, next: { generation: 2, observedAt: "2030-01-02T03:04:05.000001Z" } },
      })),
      emailTaken: record("emailTaken", (input) => ({ ok: true as const, data: { taken: taken.has((input as { email: string }).email) } })),
      reserveHandle: record("reserveHandle", (input) => {
        const { handle } = input as { handle: string };
        return handles.has(handle) ? refused("handle_taken", { suggestion: `${handle}2` }) : { ok: true as const, data: { handle } };
      }),
      upsert: record("upsert", () =>
        core === "accept"
          ? { ok: true as const, data: stored }
          : {
              ok: true as const,
              data: { ...stored, conflicts: [{ kind: "account" as const, externalId: "x", code: "email_taken" as const }] },
            },
      ),
      changeSource: record("changeSource", () =>
        core === "accept" ? { ok: true as const, data: { accountId: person.id } } : refused("ticket_invalid"),
      ),
      ticketForRequest: record("ticketForRequest", () => ({ ok: true as const, data: { ticket: "00000000-0000-4000-8000-0000000000c1" } })),
      dropTicket: record("dropTicket", () => ({ ok: true as const, data: { dropped: true as const } })),
    } as unknown as RequestDeps["source"],
    directory: {
      create: async (entry: NewEntry) => {
        calls.push({ method: "create", input: entry });
        if (entries.has(entry.handle)) return { kind: "exists" };
        entries.add(entry.handle);
        return { kind: "created", externalId: `e-${entry.handle}` };
      },
      reopen: record("reopen", () => true),
      lock: record("lock", () => true),
    },
    mail: {
      confirm: async (to, token) => void mails.push({ kind: "confirm", to, detail: token }),
      signIn: async (to) => void mails.push({ kind: "signIn", to }),
      denied: async (_request, to, reason) => void mails.push({ kind: "denied", to, detail: reason }),
      welcome: async (_request, to, entry) => void mails.push({ kind: "welcome", to, detail: entry }),
    },
  };
  return {
    deps,
    calls,
    mails,
    methods: () => calls.map((call) => call.method),
    set: (state: { accepting?: boolean; taken?: string[]; handles?: string[]; entries?: string[]; core?: "accept" | "conflict" }) => {
      if (state.accepting !== undefined) accepting = state.accepting;
      if (state.taken) taken = new Set(state.taken);
      if (state.handles) handles = new Set(state.handles);
      if (state.entries) entries = new Set(state.entries);
      if (state.core) core = state.core;
    },
  };
};

const row = async (email: string) => {
  const [found] = await sql<{ id: string; status: string; external_id: string | null; handle: string | null; failure: string | null }[]>`
    SELECT id, status, external_id, handle, failure FROM freeipa.account_requests WHERE email = ${email} ORDER BY created_at DESC LIMIT 1`;
  return found;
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
    run.set({ accepting: false });
    expect(await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en")).toEqual({
      ok: false,
      error: { code: "disabled" },
    });

    run.set({ accepting: true, taken: ["bob@example.test"] });
    // An email with an account gets a mail asking to sign in there; no request is stored.
    expect(await requestWithoutAccount(run.deps, { ...input, email: "Bob@Example.test" }, "en")).toEqual({
      ok: true,
      data: { accepted: true },
    });
    expect(run.mails).toEqual([{ kind: "signIn", to: "bob@example.test" }]);
    expect(await row("bob@example.test")).toBeUndefined();

    // Any other email gets a link; a second request replaces the link, so only the newest works.
    expect(await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en")).toEqual({
      ok: true,
      data: { accepted: true },
    });
    expect(await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en")).toEqual({
      ok: true,
      data: { accepted: true },
    });
    const [first, second] = run.mails.slice(1).map((mail) => mail.detail as string);
    expect(await row("eve@example.test")).toMatchObject({ status: "unconfirmed" });
    expect(await listRequests()).toEqual({ requests: [], next: null });
    expect(await confirmEmail(first!)).toEqual({ confirmed: false });
    expect(await confirmEmail(second!)).toEqual({ confirmed: true });
    expect(await confirmEmail(second!)).toEqual({ confirmed: false });
    expect((await listRequests()).requests).toEqual([
      expect.objectContaining({ email: "eve@example.test", account: null, status: "pending", comment: "Lab access" }),
    ]);

    // While a confirmed request waits, a new one for the email sends nothing.
    run.mails.length = 0;
    expect(await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en")).toEqual({
      ok: true,
      data: { accepted: true },
    });
    expect(run.mails).toEqual([]);
  });

  test("a confirmation link ends after 24 hours, and old unconfirmed requests are cleared", async () => {
    const run = fakes();
    await requestWithoutAccount(run.deps, { ...input, email: "old@example.test" }, "en");
    await sql`UPDATE freeipa.account_requests SET created_at = now() - interval '25 hours'`;
    expect(await confirmEmail(run.mails[0]!.detail as string)).toEqual({ confirmed: false });
    await requestWithoutAccount(run.deps, { ...input, email: "new@example.test" }, "en");
    expect(await row("old@example.test")).toBeUndefined();
  });

  test("a signed-in person's request carries Core's proof; it needs a recent sign-in and ends with a withdrawal", async () => {
    const run = fakes();
    expect(await requestForAccount(run.deps, { ...person, signIn: null }, input)).toEqual({ ok: false, error: { code: "reauthenticate" } });

    run.deps.source.ticketForRequest = async () => refused("reauthenticate");
    expect(await requestForAccount(run.deps, person, input)).toEqual({ ok: false, error: { code: "reauthenticate" } });
    expect(await row("ada@example.test")).toBeUndefined();

    const issued = fakes();
    const created = await requestForAccount(issued.deps, person, input);
    if (!created.ok) throw new Error(created.error.code);
    expect(issued.calls.find((call) => call.method === "ticketForRequest")?.input).toEqual([
      person.signIn,
      { request: created.data.request },
    ]);
    expect(await requestForAccount(issued.deps, person, input)).toEqual({ ok: false, error: { code: "already_requested" } });
    expect(await requestOf(person.id)).toMatchObject({ handle: "ada", email: "ada@example.test", status: "pending" });

    expect(await withdraw(issued.deps, person.id)).toEqual({ withdrawn: true });
    expect(issued.calls.at(-1)).toEqual({ method: "dropTicket", input: { ticket: "00000000-0000-4000-8000-0000000000c1" } });
    expect(await requestOf(person.id)).toBeNull();
    expect(await withdraw(issued.deps, person.id)).toEqual({ withdrawn: false });
  });

  test("an approval reserves the username, creates the entry, and Core takes the new account", async () => {
    const run = fakes();
    await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en");
    await confirmEmail(run.mails[0]!.detail as string);
    const id = (await row("eve@example.test"))!.id;

    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "handle_required" } });
    run.set({ handles: ["eve"] });
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({
      ok: false,
      error: { code: "handle_taken", suggestion: "eve2" },
    });
    // Meanwhile an account got the email: the administrator declines and the person signs in instead.
    run.set({ taken: ["eve@example.test"] });
    expect(await approve(run.deps, id, { handle: "eve2" }, admin, "en")).toEqual({ ok: false, error: { code: "email_taken" } });
    run.set({ taken: [], entries: ["eve2"] });
    expect(await approve(run.deps, id, { handle: "eve2" }, admin, "en")).toEqual({ ok: false, error: { code: "entry_exists" } });
    expect(await row("eve@example.test")).toMatchObject({ status: "pending", external_id: null, handle: null });

    run.set({ entries: [] });
    run.calls.length = 0;
    run.mails.length = 0;
    expect(await approve(run.deps, id, { handle: "eve2" }, admin, "en")).toEqual({ ok: true, data: { handle: "eve2" } });
    expect(run.methods()).toEqual(["status", "emailTaken", "reserveHandle", "create", "upsert"]);
    const entry = run.calls[3]!.input as NewEntry;
    expect(entry).toMatchObject({ handle: "eve2", displayName: "Ada Lovelace", email: "eve@example.test" });
    expect(run.calls[4]!.input).toEqual({
      observedAt: "2030-01-02T03:04:05.000001Z",
      account: {
        externalId: "e-eve2",
        handle: "eve2",
        profile: "user",
        givenName: "Ada",
        familyName: "Lovelace",
        displayName: "Ada Lovelace",
        email: "eve@example.test",
        expiresAt: "2031-01-01T00:00:00.000Z",
        locked: false,
        admin: false,
      },
    });
    expect(run.mails).toEqual([
      { kind: "welcome", to: "eve@example.test", detail: { handle: "eve2", password: entry.password, expiresAt: new Date("2031-01-01") } },
    ]);
    expect(await row("eve@example.test")).toMatchObject({ status: "completed", external_id: "e-eve2", handle: "eve2" });
    expect(await approve(run.deps, id, { handle: "eve2" }, admin, "en")).toEqual({ ok: false, error: { code: "not_pending" } });
  });

  test("when Core refuses after the entry exists, the entry is locked and a second approval reuses it", async () => {
    const run = fakes();
    await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en");
    await confirmEmail(run.mails[0]!.detail as string);
    const id = (await row("eve@example.test"))!.id;
    run.set({ core: "conflict" });
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({
      ok: false,
      error: { code: "refused", source: "email_taken" },
    });
    expect(run.methods().slice(-2)).toEqual(["upsert", "lock"]);
    expect(await row("eve@example.test")).toMatchObject({ status: "open", external_id: "e-eve", failure: "refused" });

    run.set({ core: "accept" });
    run.calls.length = 0;
    // The entry keeps its username: the administrator's new one does not apply.
    expect(await approve(run.deps, id, { handle: "other" }, admin, "en")).toEqual({ ok: true, data: { handle: "eve" } });
    expect(run.methods()).toEqual(["status", "emailTaken", "reserveHandle", "reopen", "upsert"]);
  });

  test("a signed-in person's account moves with the proof and keeps its username", async () => {
    const run = fakes();
    await requestForAccount(run.deps, person, input);
    const id = (await row("ada@example.test"))!.id;
    run.calls.length = 0;
    expect(await approve(run.deps, id, { handle: "someone" }, admin, "en")).toEqual({ ok: true, data: { handle: "ada" } });
    expect(run.methods()).toEqual(["status", "reserveHandle", "create", "changeSource"]);
    expect(run.calls[1]!.input).toEqual({ kind: "account", handle: "ada", account: person.id });
    expect(run.calls[3]!.input).toMatchObject({ direction: "takeover", ticket: "00000000-0000-4000-8000-0000000000c1" });
  });

  test("an approval under way is not taken twice, and a stopped one is taken over after five minutes", async () => {
    const run = fakes();
    await requestForAccount(run.deps, person, input);
    const id = (await row("ada@example.test"))!.id;
    await sql`UPDATE freeipa.account_requests SET status = 'approving', claimed_at = now() WHERE id = ${id}::uuid`;
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "not_pending" } });
    expect(await deny(run.deps, id, undefined, admin, "en")).toEqual({ ok: false, error: { code: "not_pending" } });
    await sql`UPDATE freeipa.account_requests SET claimed_at = now() - interval '6 minutes' WHERE id = ${id}::uuid`;
    expect(await approve(run.deps, id, {}, admin, "en")).toMatchObject({ ok: true });
  });

  test("a declined request ends Core's proof, and the person gets the reason", async () => {
    const run = fakes();
    await requestForAccount(run.deps, person, input);
    const id = (await row("ada@example.test"))!.id;
    expect(await deny(run.deps, id, " Not a member of the lab. ", admin, "en")).toEqual({ ok: true, data: { denied: true } });
    expect(run.calls.at(-1)).toEqual({ method: "dropTicket", input: { ticket: "00000000-0000-4000-8000-0000000000c1" } });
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
