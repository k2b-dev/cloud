import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { AccountSourceError, SourceAccount, SourceSyncResult } from "@k2b/cloud/contracts";
import type { FreeIpaConfig } from "@k2b/cloud/services";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "../../migrate";
import { directoryWith } from "./directory";
import {
  APPROVAL_SECONDS,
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
const groups = { groupsBaseSync: ["cloud-users"], groupsBaseIpaRealm: ["staff"], groupsExcluded: [], adminGroups: ["admins"] };

type Raw = Record<string, unknown>;
type Answer = {
  result: { result: unknown } | null;
  error: { code: number; name: string; message: string; kind: "rpc" } | null;
  id: number;
};
const answer = (value: unknown): Answer => ({ result: { result: value }, error: null, id: 0 });
const rpcError = (code: number, name: string): Answer => ({ result: null, error: { code, name, message: name, kind: "rpc" }, id: 0 });
const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);
const isLocked = (user: Raw | undefined) => String(first(user?.nsaccountlock)) === "true";

/**
 * FreeIPA as its JSON-RPC answers, behind the application's own directory steps; Core and the mail record every
 * call. `down` makes a method fail; `lost` loses a method's answer after its effect; `during` runs inside a call.
 */
const fakes = () => {
  const calls: { method: string; input: unknown }[] = [];
  const mails: { kind: string; to: string; detail?: unknown }[] = [];
  const users = new Map<string, Raw>();
  const state = {
    accepting: true,
    taken: new Set<string>(),
    handles: new Set<string>(),
    /** External IDs of the accounts Core holds for the source, with their Core account. */
    core: new Map<string, string>(),
    /** Usernames of Core accounts of other sources, such as the person's own until it moves. */
    local: new Set<string>([person.handle]),
    ticketUsed: false,
    /** The person's account has a Linux identity that Core manages, so Core refuses to move it. */
    linuxIdentity: false,
    down: new Set<string>(),
    lost: null as string | null,
    during: null as null | { method: string; run: () => Promise<void> },
    /** Whether the notification service takes the mail. */
    mailAccepted: true,
    /** The entry's lock state whenever Core wrote the account or the welcome mail went out. */
    seen: [] as { at: string; locked: boolean }[],
  };
  const record = (method: string, value: unknown) => calls.push({ method, input: value });
  const hook = async (method: string) => {
    if (state.during?.method === method) await state.during.run();
  };

  const call = async (method: string, args: string[], options: Raw): Promise<Answer> => {
    record(method, { args, options });
    await hook(method);
    if (state.down.has(method)) return rpcError(903, "NetworkError");
    const [name = ""] = args;
    const user = users.get(name);
    let reply: Answer;
    if (method === "user_show") reply = user ? answer({ ...user }) : rpcError(4001, "NotFound");
    else if (method === "user_add") {
      if (user) reply = rpcError(4002, "DuplicateEntry");
      else {
        const description = String((options.setattr as string[])[0]).replace(/^description=/, "");
        const created = {
          uid: [name],
          ipauniqueid: [`e-${name}`],
          description: [description],
          givenname: [options.givenname],
          sn: [options.sn],
          displayname: [options.displayname],
          mail: [options.mail],
          krbprincipalexpiration: [options.krbprincipalexpiration],
          nsaccountlock: [options.nsaccountlock === true],
          password: options.userpassword,
          memberof_group: [] as string[],
        };
        users.set(name, created);
        reply = answer(created);
      }
    } else if (!user) reply = rpcError(4001, "NotFound");
    else if (method === "user_mod") {
      user.password = options.userpassword;
      if (options.nsaccountlock === true) user.nsaccountlock = [true];
      reply = answer(user);
    } else if (method === "user_disable") {
      reply = isLocked(user) ? rpcError(4202, "AlreadyInactive") : answer(true);
      user.nsaccountlock = [true];
    } else if (method === "user_enable") {
      reply = isLocked(user) ? answer(true) : rpcError(4202, "AlreadyActive");
      user.nsaccountlock = [false];
    } else throw new Error(`Unexpected FreeIPA method ${method}`);
    if (state.lost === method) throw new Error(`answer of ${method} lost`);
    return reply;
  };
  const groupCall = async (method: string, args: string[], options: Raw): Promise<Answer> => {
    record(method, { args, options });
    await hook(method);
    if (state.down.has(method)) return rpcError(903, "NetworkError");
    const [group = ""] = args;
    for (const name of options.user as string[]) {
      const user = users.get(name);
      if (user && !(user.memberof_group as string[]).includes(group)) (user.memberof_group as string[]).push(group);
    }
    return answer({ cn: [group] });
  };
  const config = { ...groups, enabled: true, configured: true } as unknown as FreeIpaConfig;
  const directory = directoryWith(async () => ({
    config,
    call: (method, args, options) => (method.startsWith("group_") ? groupCall(method, args, options) : call(method, args, options)),
  }));

  const watch = (at: string, account: SourceAccount) => state.seen.push({ at, locked: isLocked(users.get(account.handle)) });
  const deps: RequestDeps = {
    accepting: async () => state.accepting,
    expiry: async () => new Date(expiresAt),
    directory,
    source: {
      status: async () => {
        record("status", null);
        return {
          ok: true as const,
          data: { owned: true, generation: 1, next: { generation: 2, observedAt: "2030-01-02T03:04:05.000001Z" } },
        };
      },
      emailTaken: async ({ email }: { email: string }) => {
        record("emailTaken", email);
        return { ok: true as const, data: { taken: state.taken.has(email) } };
      },
      reserveHandle: async (reservation: { handle: string }) => {
        record("reserveHandle", reservation);
        return state.handles.has(reservation.handle)
          ? refused("handle_taken", { suggestion: `${reservation.handle}2` })
          : { ok: true as const, data: { handle: reservation.handle } };
      },
      upsert: async ({ account }: { account: SourceAccount }) => {
        record("upsert", account);
        watch("upsert", account);
        await hook("upsert");
        if (state.down.has("upsert"))
          return { ok: true as const, data: result({}, [{ kind: "account", externalId: account.externalId, code: "email_taken" }]) };
        if (state.core.has(account.externalId)) return { ok: true as const, data: result({ updated: 1 }) };
        if (state.local.has(account.handle))
          return { ok: true as const, data: result({}, [{ kind: "account", externalId: account.externalId, code: "handle_taken" }]) };
        state.core.set(account.externalId, crypto.randomUUID());
        if (state.lost === "upsert") throw new Error("answer of upsert lost");
        return { ok: true as const, data: result({ created: 1 }) };
      },
      changeSource: async ({ account }: { account: SourceAccount }) => {
        record("changeSource", account);
        watch("changeSource", account);
        if (state.down.has("changeSource")) return refused("account_source_unavailable");
        if (state.linuxIdentity) return refused("local_linux_identity");
        if (state.ticketUsed) return refused("ticket_invalid");
        state.ticketUsed = true;
        state.local.delete(account.handle);
        state.core.set(account.externalId, person.id);
        if (state.lost === "changeSource") throw new Error("answer of changeSource lost");
        return { ok: true as const, data: { accountId: person.id } };
      },
      accountOf: async ({ externalId }: { externalId: string }) => {
        record("accountOf", externalId);
        return { ok: true as const, data: { account: state.core.get(externalId) ?? null } };
      },
      ticketForRequest: async (...args: unknown[]) => {
        record("ticketForRequest", args);
        await hook("ticketForRequest");
        return { ok: true as const, data: { ticket } };
      },
      dropTicket: async (drop: unknown) => {
        record("dropTicket", drop);
        return { ok: true as const, data: { dropped: true as const } };
      },
    } as unknown as RequestDeps["source"],
    mail: {
      confirm: async (to, token) => {
        mails.push({ kind: "confirm", to, detail: token });
        return state.mailAccepted;
      },
      signIn: async (to) => {
        mails.push({ kind: "signIn", to });
        return state.mailAccepted;
      },
      denied: async (_request, to, reason) => {
        mails.push({ kind: "denied", to, detail: reason });
        return state.mailAccepted;
      },
      welcome: async (key, to, entry) => {
        mails.push({ kind: "welcome", to, detail: { key, ...entry } });
        state.seen.push({ at: "welcome", locked: isLocked(users.get(entry.handle)) });
        await hook("welcome");
        return state.mailAccepted;
      },
    },
  };
  return {
    deps,
    calls,
    mails,
    state,
    users,
    methods: () => calls.map((call) => call.method),
    clear: () => {
      calls.length = 0;
      mails.length = 0;
      state.seen.length = 0;
    },
    /** A user someone else made in FreeIPA with this name. */
    foreign: (name: string) =>
      users.set(name, { uid: [name], ipauniqueid: [`foreign-${name}`], nsaccountlock: [false], memberof_group: [] as string[] }),
  };
};
type Run = ReturnType<typeof fakes>;

type Stored = {
  id: string;
  status: string;
  external_id: string | null;
  handle: string | null;
  failure: string | null;
  failure_source: string | null;
  creating_at: Date | null;
  ticket: string | null;
};
const row = async (email: string) => {
  const [found] = await sql<Stored[]>`SELECT id, status, external_id, handle, failure, failure_source, creating_at,
      ticket::text AS ticket
    FROM freeipa.account_requests WHERE email = ${email} ORDER BY created_at DESC LIMIT 1`;
  return found;
};

/** A confirmed request of a person without an account. */
const confirmed = async (run: Run, email = "eve@example.test") => {
  await requestWithoutAccount(run.deps, { ...input, email }, "en");
  await confirmEmail(run.deps, run.mails.at(-1)?.detail as string);
  run.clear();
  return (await row(email))?.id ?? "";
};

/** A signed-in person's request, with Core's proof. */
const signedIn = async (run: Run) => {
  await requestForAccount(run.deps, person, input);
  run.clear();
  return (await row("ada@example.test"))?.id ?? "";
};

/** The time after an approval without every FreeIPA answer has passed. */
const settle = (id: string) => sql`UPDATE freeipa.account_requests SET settles_at = now() - interval '1 second' WHERE id = ${id}::uuid`;

type Welcome = { key: string; handle: string; password: string; expiresAt: Date | null };
const welcomed = (run: Run) => run.mails.filter((mail) => mail.kind === "welcome").map((mail) => mail.detail as Welcome);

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

    // Any other email gets a link; a second request replaces the link, so only the newest works. A link the
    // notification service did not take changes nothing in the answer.
    run.state.mailAccepted = false;
    await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en");
    run.state.mailAccepted = true;
    expect(await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en")).toEqual({
      ok: true,
      data: { accepted: true },
    });
    const [old, link] = run.mails.slice(1).map((mail) => mail.detail as string);
    expect(await row("eve@example.test")).toMatchObject({ status: "unconfirmed" });
    expect(await listRequests()).toEqual({ requests: [], next: null });
    expect(await confirmEmail(run.deps, old ?? "")).toEqual({ ok: true, data: { confirmed: false } });
    // While requests are closed, a link confirms nothing.
    run.state.accepting = false;
    expect(await confirmEmail(run.deps, link ?? "")).toEqual({ ok: false, error: { code: "disabled" } });
    run.state.accepting = true;
    expect(await confirmEmail(run.deps, link ?? "")).toEqual({ ok: true, data: { confirmed: true } });
    expect(await confirmEmail(run.deps, link ?? "")).toEqual({ ok: true, data: { confirmed: false } });
    expect((await listRequests()).requests).toEqual([
      expect.objectContaining({ email: "eve@example.test", account: null, status: "pending", comment: "Lab access" }),
    ]);

    // While a confirmed request waits, a new one for the email sends nothing.
    run.clear();
    await requestWithoutAccount(run.deps, { ...input, email: "eve@example.test" }, "en");
    expect(run.mails).toEqual([]);
  });

  test("a confirmation link ends after 24 hours, and old unconfirmed requests are cleared", async () => {
    const run = fakes();
    await requestWithoutAccount(run.deps, { ...input, email: "old@example.test" }, "en");
    await sql`UPDATE freeipa.account_requests SET created_at = now() - interval '25 hours'`;
    expect(await confirmEmail(run.deps, run.mails[0]?.detail as string)).toEqual({ ok: true, data: { confirmed: false } });
    await requestWithoutAccount(run.deps, { ...input, email: "new@example.test" }, "en");
    expect(await row("old@example.test")).toBeUndefined();
  });

  test("a signed-in person's request is stored only with Core's proof; it needs a recent sign-in and ends with a withdrawal", async () => {
    const run = fakes();
    expect(await requestForAccount(run.deps, { ...person, signIn: null }, input)).toEqual({ ok: false, error: { code: "reauthenticate" } });
    run.deps.source.ticketForRequest = async () => refused("reauthenticate");
    expect(await requestForAccount(run.deps, person, input)).toEqual({ ok: false, error: { code: "reauthenticate" } });
    expect(await row("ada@example.test")).toBeUndefined();

    const issued = fakes();
    const seen: unknown[] = [];
    issued.state.during = { method: "ticketForRequest", run: async () => void seen.push(await listRequests(), await requestOf(person.id)) };
    const created = await requestForAccount(issued.deps, person, input);
    expect(created).toEqual({ ok: true, data: { request: expect.any(String) } });
    expect(seen).toEqual([{ requests: [], next: null }, null]);
    expect(issued.calls.find((call) => call.method === "ticketForRequest")?.input).toEqual([
      person.signIn,
      { request: created.ok ? created.data.request : "" },
    ]);
    expect(await row("ada@example.test")).toMatchObject({ status: "pending", ticket });
    // A second request would replace Core's proof of the first: it is refused before Core is asked.
    issued.clear();
    expect(await requestForAccount(issued.deps, person, input)).toEqual({ ok: false, error: { code: "already_requested" } });
    expect(issued.methods()).not.toContain("ticketForRequest");

    expect(await withdraw(issued.deps, person.id)).toEqual({ withdrawn: true });
    expect(issued.calls.at(-1)).toEqual({ method: "dropTicket", input: { ticket } });
    expect(await requestOf(person.id)).toBeNull();
    expect(await withdraw(issued.deps, person.id)).toEqual({ withdrawn: false });
  });

  test("two submissions of one person at once ask Core for one proof; a stopped one gives way", async () => {
    const run = fakes();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let issuing = () => {};
    const inside = new Promise<void>((resolve) => {
      issuing = resolve;
    });
    run.state.during = {
      method: "ticketForRequest",
      run: async () => {
        issuing();
        await gate;
      },
    };
    const a = requestForAccount(run.deps, person, input);
    await inside;
    // While the first one waits for Core, the second one is refused before it asks.
    expect(await requestForAccount(run.deps, person, input)).toEqual({ ok: false, error: { code: "already_requested" } });
    release();
    expect(await a).toMatchObject({ ok: true });
    expect(run.methods().filter((method) => method === "ticketForRequest")).toHaveLength(1);

    // A submission that stopped before the proof gives way once its sign-in can no longer get one.
    await sql`DELETE FROM freeipa.account_requests`;
    await sql`INSERT INTO freeipa.account_requests (account, handle, email, given_name, family_name, status, created_at)
      VALUES (${person.id}::uuid, 'ada', 'ada@example.test', 'Ada', 'Lovelace', 'unconfirmed', now() - interval '9 minutes')`;
    run.state.during = null;
    expect(await requestForAccount(run.deps, person, input)).toEqual({ ok: false, error: { code: "already_requested" } });
    await sql`UPDATE freeipa.account_requests SET created_at = now() - interval '12 minutes'`;
    expect(await requestForAccount(run.deps, person, input)).toMatchObject({ ok: true });
  });

  test("an approval keeps the entry locked until Core took the account and the welcome mail went out", async () => {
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
    // Someone else's user has the name: it gets nothing, and the administrator picks another name.
    run.foreign("eve2");
    run.clear();
    expect(await approve(run.deps, id, { handle: "eve2" }, admin, "en")).toEqual({ ok: false, error: { code: "entry_exists" } });
    expect(run.methods()).not.toContain("user_disable");
    expect(run.methods()).not.toContain("group_add_member");
    expect(await row("eve@example.test")).toMatchObject({ status: "pending", external_id: null, handle: null, creating_at: null });

    run.clear();
    expect(await approve(run.deps, id, { handle: "eve3" }, admin, "en")).toEqual({ ok: true, data: { handle: "eve3" } });
    expect(run.methods()).toEqual([
      "status",
      "emailTaken",
      "reserveHandle",
      "user_add",
      "user_show",
      "group_add_member",
      "user_show",
      "group_add_member",
      "user_show",
      "upsert",
      "user_show",
      "user_mod",
      "user_show",
      "user_enable",
      "status",
      "user_show",
      "group_add_member",
      "user_show",
      "group_add_member",
      "user_show",
      "upsert",
    ]);
    const entry = run.users.get("eve3");
    expect(entry).toMatchObject({
      description: [`Cloud account request ${id}`],
      memberof_group: ["cloud-users", "staff"],
      nsaccountlock: [false],
    });
    expect(run.calls[3]?.input).toMatchObject({
      options: { nsaccountlock: true, mail: "eve@example.test", displayname: "Ada Lovelace" },
    });
    expect(run.calls[3]?.input).not.toMatchObject({ options: { userpassword: expect.anything() } });
    // The password is written after the mail that tells it, and locks in the same write.
    expect(run.calls.find((call) => call.method === "user_mod")?.input).toMatchObject({
      options: { userpassword: entry?.password, nsaccountlock: true },
    });
    expect(run.state.seen).toEqual([
      { at: "upsert", locked: true },
      { at: "welcome", locked: true },
      { at: "upsert", locked: false },
    ]);
    // Core takes the account as FreeIPA shows it.
    expect(run.calls[9]?.input).toMatchObject({ externalId: "e-eve3", handle: "eve3", profile: "user", expiresAt, locked: true });
    const [mail] = welcomed(run);
    expect(mail).toEqual({
      key: expect.stringMatching(new RegExp(`^${id}:`)),
      handle: "eve3",
      password: String(entry?.password),
      expiresAt: new Date(expiresAt),
    });
    expect(await row("eve@example.test")).toMatchObject({ status: "completed", external_id: "e-eve3", handle: "eve3", failure: null });
    expect(await approve(run.deps, id, { handle: "eve3" }, admin, "en")).toEqual({ ok: false, error: { code: "not_pending" } });
  });

  test("an approval whose user_add answer was lost finds its entry again and opens it with the mailed password", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.lost = "user_add";
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({ ok: false, error: { code: "directory_unavailable" } });
    expect(await row("eve@example.test")).toMatchObject({ status: "pending", external_id: null, handle: "eve" });
    expect(isLocked(run.users.get("eve"))).toBe(true);

    run.state.lost = null;
    // A sync took the locked entry into Core meanwhile: Core's account has the email and the username now.
    run.state.taken = new Set(["eve@example.test"]);
    run.state.handles = new Set(["eve"]);
    run.state.core.set("e-eve", crypto.randomUUID());
    // The request waits until a late write of the lost call would have landed.
    expect(await approve(run.deps, id, { handle: "someone" }, admin, "en")).toEqual({ ok: false, error: { code: "settling" } });
    await settle(id);
    run.clear();
    // The username stays: the administrator's new one does not apply.
    expect(await approve(run.deps, id, { handle: "someone" }, admin, "en")).toEqual({ ok: true, data: { handle: "eve" } });
    expect(run.methods()).not.toContain("emailTaken");
    expect(run.methods()).not.toContain("reserveHandle");
    expect([...run.users.keys()]).toEqual(["eve"]);
    expect(isLocked(run.users.get("eve"))).toBe(false);
    expect(welcomed(run).map((mail) => mail.password)).toEqual([String(run.users.get("eve")?.password)]);
  });

  test("when Core refuses after the entry exists, it stays locked and a second approval reuses it", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.down.add("upsert");
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({
      ok: false,
      error: { code: "refused", source: "email_taken" },
    });
    expect(isLocked(run.users.get("eve"))).toBe(true);
    expect(run.mails).toEqual([]);
    expect(await row("eve@example.test")).toMatchObject({
      status: "open",
      external_id: "e-eve",
      failure: "refused",
      failure_source: "email_taken",
    });

    run.state.down.delete("upsert");
    run.clear();
    expect(await approve(run.deps, id, { handle: "other" }, admin, "en")).toEqual({ ok: true, data: { handle: "eve" } });
    expect(run.methods().slice(0, 2)).toEqual(["status", "user_show"]);
    expect(run.methods()).not.toContain("emailTaken");
    expect(isLocked(run.users.get("eve"))).toBe(false);
    expect(await row("eve@example.test")).toMatchObject({ status: "completed", failure: null, failure_source: null });
  });

  test("Core's code stays with a refused approval for the administrators' list; another stop replaces it", async () => {
    const run = fakes();
    const id = await signedIn(run);
    run.state.linuxIdentity = true;
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({
      ok: false,
      error: { code: "refused", source: "local_linux_identity" },
    });
    const listed = (await listRequests()).requests.find((request) => request.id === id);
    expect(listed).toMatchObject({ failure: "refused", failureSource: "local_linux_identity" });

    // a stop without a code of Core leaves none behind
    run.state.linuxIdentity = false;
    run.state.down.add("changeSource");
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "unavailable" } });
    expect((await listRequests()).requests.find((request) => request.id === id)).toMatchObject({
      failure: "unavailable",
      failureSource: null,
    });
  });

  test("a welcome mail the notification service did not take leaves the entry locked; the next approval mails a new password", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.mailAccepted = false;
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({ ok: false, error: { code: "mail_failed" } });
    expect(isLocked(run.users.get("eve"))).toBe(true);
    expect(await row("eve@example.test")).toMatchObject({ status: "open", failure: "mail_failed" });

    // Core holds the account now: its email and username are not checked again, and Core updates it.
    run.state.mailAccepted = true;
    run.state.taken = new Set(["eve@example.test"]);
    run.state.handles = new Set(["eve"]);
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: true, data: { handle: "eve" } });
    const [failed, sent] = welcomed(run);
    expect(sent?.key).not.toBe(failed?.key);
    expect(sent?.password).not.toBe(failed?.password);
    expect(run.users.get("eve")?.password).toBe(sent?.password);
    expect(run.state.core.size).toBe(1);
  });

  test("a late write of an earlier approval opens the entry only with a password the person was told", async () => {
    const run = fakes();
    const id = await confirmed(run);
    // Approval A mailed its password and wrote it; its unlock got no answer.
    run.state.down.add("user_enable");
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({ ok: false, error: { code: "directory_unavailable" } });
    run.state.down.delete("user_enable");
    await settle(id);
    // Approval B: its mail is not taken, so it writes no password.
    run.state.mailAccepted = false;
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "mail_failed" } });
    // A's unlock lands now.
    Object.assign(run.users.get("eve") ?? {}, { nsaccountlock: [false] });
    const [told] = welcomed(run);
    expect(run.users.get("eve")?.password).toBe(told?.password);
  });

  test("an approval that throws locks the entry and gives the request back", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.during = {
      method: "welcome",
      run: async () => {
        throw new Error("mail service stopped");
      },
    };
    await expect(approve(run.deps, id, { handle: "eve" }, admin, "en")).rejects.toThrow("mail service stopped");
    expect(isLocked(run.users.get("eve"))).toBe(true);
    expect(await row("eve@example.test")).toMatchObject({ status: "open", failure: "unavailable" });
  });

  test("a different user with the saved name gets no group and is never opened", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.down.add("upsert");
    await approve(run.deps, id, { handle: "eve" }, admin, "en");
    // The entry was deleted and someone made another user with the name.
    run.users.delete("eve");
    run.foreign("eve");
    run.state.down.delete("upsert");
    run.clear();
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "entry_changed" } });
    expect(run.methods()).toEqual(["status", "user_show", "user_show"]);

    // The same between the read and the new password. FreeIPA has no conditional write, so only its answer shows
    // the replacement, which a FreeIPA administrator made. The write that sets the password also locks: the
    // replacement ends locked, and nothing after it gets a group or opens it.
    const again = fakes();
    const other = await confirmed(again, "max@example.test");
    again.state.down.add("upsert");
    await approve(again.deps, other, { handle: "max" }, admin, "en");
    again.state.down.delete("upsert");
    again.state.during = {
      method: "user_mod",
      run: async () => {
        again.users.delete("max");
        again.foreign("max");
      },
    };
    again.clear();
    expect(await approve(again.deps, other, {}, admin, "en")).toEqual({ ok: false, error: { code: "entry_changed" } });
    const afterwards = again.methods().slice(again.methods().indexOf("user_mod"));
    expect(afterwards).not.toContain("group_add_member");
    expect(afterwards).not.toContain("user_enable");
    expect(again.users.get("max")).toMatchObject({ memberof_group: [], nsaccountlock: [true] });

    // The same between two groups: the replacement gets no further group, and nothing opens it.
    const third = fakes();
    const late = await confirmed(third, "mia@example.test");
    third.state.during = {
      method: "group_add_member",
      run: async () => {
        third.state.during = null;
        third.users.delete("mia");
        third.foreign("mia");
        Object.assign(third.users.get("mia") ?? {}, { nsaccountlock: [true] });
      },
    };
    expect(await approve(third.deps, late, { handle: "mia" }, admin, "en")).toEqual({ ok: false, error: { code: "entry_changed" } });
    expect(third.methods().filter((method) => method === "group_add_member")).toHaveLength(1);
    expect(isLocked(third.users.get("mia"))).toBe(true);
    expect(welcomed(third)).toEqual([]);
  });

  test("a lock that fails is shown, and declining waits until the entry is locked", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.down = new Set(["group_add_member"]);
    await approve(run.deps, id, { handle: "eve" }, admin, "en");
    await settle(id);
    // The entry stayed locked from its creation; a failed lock afterwards is shown all the same.
    run.state.down = new Set(["user_mod", "user_disable"]);
    Object.assign(run.users.get("eve") ?? {}, { nsaccountlock: [false] });
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "directory_unavailable" } });
    expect(await row("eve@example.test")).toMatchObject({ status: "open", failure: "entry_unlocked" });
    expect(await deny(run.deps, id, undefined, admin, "en")).toEqual({ ok: false, error: { code: "settling" } });
    await settle(id);

    expect(await deny(run.deps, id, undefined, admin, "en")).toEqual({ ok: false, error: { code: "directory_unavailable" } });
    expect(await row("eve@example.test")).toMatchObject({ status: "open" });
    // The lock the decline sent may still land.
    run.state.down = new Set();
    expect(await deny(run.deps, id, undefined, admin, "en")).toEqual({ ok: false, error: { code: "settling" } });
    await settle(id);
    expect(await deny(run.deps, id, undefined, admin, "en")).toEqual({ ok: true, data: { denied: true } });
    expect(isLocked(run.users.get("eve"))).toBe(true);
  });

  test("a signed-in person's account moves with the proof and keeps its username, also when the answer was lost", async () => {
    const run = fakes();
    const id = await signedIn(run);
    expect(await approve(run.deps, id, { handle: "someone" }, admin, "en")).toEqual({ ok: true, data: { handle: "ada" } });
    expect(run.calls.find((call) => call.method === "reserveHandle")?.input).toEqual({
      kind: "account",
      handle: "ada",
      account: person.id,
    });
    expect(run.calls.find((call) => call.method === "changeSource")?.input).toMatchObject({ handle: "ada", locked: true });
    expect(isLocked(run.users.get("ada"))).toBe(false);

    // Core moved the account and used the proof, then the answer was lost: Core names the person's account.
    await sql`DELETE FROM freeipa.account_requests`;
    const lost = fakes();
    const again = await signedIn(lost);
    lost.state.lost = "changeSource";
    await expect(approve(lost.deps, again, {}, admin, "en")).rejects.toThrow("answer of changeSource lost");
    expect(isLocked(lost.users.get("ada"))).toBe(true);
    lost.state.lost = null;
    lost.clear();
    expect(await approve(lost.deps, again, {}, admin, "en")).toEqual({ ok: true, data: { handle: "ada" } });
    expect(lost.methods().filter((method) => ["changeSource", "accountOf", "upsert"].includes(method))).toEqual([
      "changeSource",
      "accountOf",
      "upsert",
    ]);
    expect([...lost.state.core.values()]).toEqual([person.id]);
  });

  test("a used proof without a move is refused, and Core is never asked to create an account", async () => {
    const run = fakes();
    const id = await signedIn(run);
    run.state.down.add("changeSource");
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "unavailable" } });
    // Core was asked but did not move the account; the proof then ends elsewhere, for example with the sign-in epoch.
    run.state.down.delete("changeSource");
    run.state.ticketUsed = true;
    run.clear();
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "refused", source: "ticket_invalid" } });
    expect(run.methods()).not.toContain("upsert");
    expect(run.state.core.size).toBe(0);
    expect(isLocked(run.users.get("ada"))).toBe(true);
  });

  test("while an approval works on a request, nothing else acts on it; one left by a stopped process waits until its writes landed", async () => {
    const run = fakes();
    const id = await signedIn(run);
    // In this process: a second approval and a decline while the first one waits for FreeIPA, also with the request's
    // ID spelled in capitals.
    const meanwhile: unknown[] = [];
    const spelled = id.toUpperCase();
    run.state.during = {
      method: "user_add",
      run: async () =>
        void meanwhile.push(await approve(run.deps, spelled, {}, admin, "en"), await deny(run.deps, spelled, undefined, admin, "en")),
    };
    expect(await approve(run.deps, id, {}, admin, "en")).toEqual({ ok: true, data: { handle: "ada" } });
    expect(meanwhile).toEqual([
      { ok: false, error: { code: "not_pending" } },
      { ok: false, error: { code: "not_pending" } },
    ]);
    expect(run.mails.filter((mail) => mail.kind === "denied")).toEqual([]);

    // In another process: its database session holds the request's lock.
    await sql`DELETE FROM freeipa.account_requests`;
    const next = fakes();
    const other = await signedIn(next);
    const elsewhere = await sql.reserve();
    try {
      await elsewhere`SELECT pg_advisory_lock(hashtextextended(${`freeipa.account_request:${other}`}, 0))`;
      expect(await approve(next.deps, other.toUpperCase(), {}, admin, "en")).toEqual({ ok: false, error: { code: "not_pending" } });
      expect(await deny(next.deps, other.toUpperCase(), undefined, admin, "en")).toEqual({ ok: false, error: { code: "not_pending" } });
      expect(next.calls).toEqual([]);
      // That process stops in the middle of its approval: the database ends its session and the lock.
      await sql`UPDATE freeipa.account_requests SET status = 'approving', claimed_at = now(), attempt = gen_random_uuid(),
          settles_at = now() + make_interval(secs => ${2 * APPROVAL_SECONDS}) WHERE id = ${other}::uuid`;
      await elsewhere`SELECT pg_advisory_unlock_all()`;
    } finally {
      elsewhere.release();
    }
    // Its FreeIPA writes may still land until its deadline and the settle time after it have passed.
    expect(await approve(next.deps, other, {}, admin, "en")).toEqual({ ok: false, error: { code: "settling" } });
    expect(await deny(next.deps, other, undefined, admin, "en")).toEqual({ ok: false, error: { code: "settling" } });
    await settle(other);
    expect(await approve(next.deps, other, {}, admin, "en")).toEqual({ ok: true, data: { handle: "ada" } });
  });

  test("an approval or a decline that loses its lock while FreeIPA answers never undoes what the next holder decided", async () => {
    // The database ends the session that holds the lock, as when the connection breaks.
    const lose = () => sql`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND granted
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;

    // An approval opens the entry after another process declined the request and locked it: it locks it again.
    const run = fakes();
    const id = await confirmed(run);
    run.state.during = {
      method: "user_enable",
      run: async () => {
        await lose();
        await sql`UPDATE freeipa.account_requests SET status = 'denied', attempt = NULL WHERE id = ${id}::uuid`;
      },
    };
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({ ok: false, error: { code: "unavailable" } });
    expect(await row("eve@example.test")).toMatchObject({ status: "denied" });
    expect(isLocked(run.users.get("eve"))).toBe(true);

    // A decline locks the entry after another process completed its approval: it opens it again and declines nothing.
    const next = fakes();
    const other = await confirmed(next, "max@example.test");
    next.state.down.add("upsert");
    await approve(next.deps, other, { handle: "max" }, admin, "en");
    next.state.down.delete("upsert");
    next.state.during = {
      method: "user_disable",
      run: async () => {
        await lose();
        Object.assign(next.users.get("max") ?? {}, { nsaccountlock: [false] });
        await sql`UPDATE freeipa.account_requests SET status = 'completed', attempt = NULL WHERE id = ${other}::uuid`;
      },
    };
    next.clear();
    expect(await deny(next.deps, other, "No.", admin, "en")).toEqual({ ok: false, error: { code: "unavailable" } });
    expect(await row("max@example.test")).toMatchObject({ status: "completed" });
    expect(isLocked(next.users.get("max"))).toBe(false);
    expect(next.mails).toEqual([]);
  });

  test("an approval that no longer owns its request sends no lock when it stops", async () => {
    const run = fakes();
    const id = await confirmed(run);
    // While Core answers, another approval finished the request and opened its entry.
    run.state.during = {
      method: "upsert",
      run: async () => {
        Object.assign(run.users.get("eve") ?? {}, { nsaccountlock: [false] });
        await sql`UPDATE freeipa.account_requests SET status = 'completed', attempt = NULL WHERE id = ${id}::uuid`;
      },
    };
    run.state.down.add("upsert");
    expect(await approve(run.deps, id, { handle: "eve" }, admin, "en")).toEqual({ ok: false, error: { code: "unavailable" } });
    expect(run.methods()).not.toContain("user_disable");
    expect(isLocked(run.users.get("eve"))).toBe(false);
    expect(await row("eve@example.test")).toMatchObject({ status: "completed" });
  });

  test("an unanswered write keeps the request settling, also when its cleanup fails and runs again", async () => {
    const run = fakes();
    const id = await confirmed(run);
    let failures = 1;
    const deps: RequestDeps = {
      ...run.deps,
      directory: {
        ...run.deps.directory,
        lock: async (target, signal) => {
          if (failures-- > 0) throw new Error("connection reset");
          return run.deps.directory.lock(target, signal);
        },
      },
    };
    run.state.down.add("user_mod");
    await expect(approve(deps, id, { handle: "eve" }, admin, "en")).rejects.toThrow("connection reset");
    run.state.down.delete("user_mod");
    expect(await row("eve@example.test")).toMatchObject({ status: "open" });
    expect(await approve(deps, id, {}, admin, "en")).toEqual({ ok: false, error: { code: "settling" } });
  });

  test("a decline that no longer owns the request declines nothing", async () => {
    const run = fakes();
    const id = await confirmed(run);
    run.state.down.add("upsert");
    await approve(run.deps, id, { handle: "eve" }, admin, "en");
    run.state.down.delete("upsert");
    // While FreeIPA locks the entry, the decline's time ran out and an approval took the request and gave it back
    // as it was read.
    run.state.during = {
      method: "user_disable",
      run: async () => {
        await sql`UPDATE freeipa.account_requests SET status = 'open', attempt = NULL,
            settles_at = now() + make_interval(secs => ${APPROVAL_SECONDS}) WHERE id = ${id}::uuid`;
      },
    };
    run.clear();
    expect(await deny(run.deps, id, "No.", admin, "en")).toEqual({ ok: false, error: { code: "unavailable" } });
    expect(await row("eve@example.test")).toMatchObject({ status: "open" });
    expect(run.mails).toEqual([]);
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
    const page = await listRequests();
    expect(page.requests).toHaveLength(REQUEST_PAGE);
    expect(page.requests[0]?.email).toBe("p1@example.test");
    const second = await listRequests(page.next ?? undefined);
    expect(second).toEqual({ requests: [expect.objectContaining({ email: `p${REQUEST_PAGE + 1}@example.test` })], next: null });
  });
});
